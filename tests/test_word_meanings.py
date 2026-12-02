import csv
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from modules.ai_service import AIService
from modules.data_paths import migrate_data
from web_services.common import ApiError
from web_services.conjugation import ConjugationService
from web_services.grammar import GrammarService
from web_services.vocabulary import MEANING_LANGUAGES, WordService


class WordMeaningsTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.service = WordService(Path(self.temp.name) / "words.csv")
        self.word = self.service.create({
            "word": "猫", "reading": "ねこ", "meaning": "cat", "part_of_speech": "n",
        })
        self.meanings = dict(zip(MEANING_LANGUAGES, ("貓", "猫", "cat", "고양이", "ネコ科の動物")))

    def suggestion(self, **changes):
        return {**self.word, "reason": "OK", "related_words": [], "meanings": self.meanings, **changes}

    def test_check_persists_translations_for_unchanged_word(self):
        result = self.service.finish_ai_check([self.suggestion()], [self.word])
        self.assertEqual(result[0]["meanings"], self.meanings)
        self.assertEqual(self.service.all()[0]["meanings"], self.meanings)
        with self.service.meanings_path.open(encoding="utf-8", newline="") as file:
            row = next(csv.DictReader(file))
        self.assertEqual(row["uuid"], self.word["id"])
        self.assertEqual(row["zh-tw"], "貓")

    def test_corrected_word_is_not_translated_until_applied(self):
        suggested = self.suggestion(word="子猫", reading="こねこ", meaning="kitten")
        self.service.finish_ai_check([suggested], [self.word])
        self.assertEqual(self.service.all()[0]["meanings"]["zh-tw"], "")
        applied = self.service.apply_corrections([suggested])
        self.assertEqual(applied[0]["meanings"], self.meanings)
        self.assertEqual(self.service.all()[0]["word"], "子猫")

    def test_edit_invalidates_and_delete_removes_translations(self):
        self.service.finish_ai_check([self.suggestion()], [self.word])
        changed = self.service.update(self.word["id"], {
            "word": "犬", "reading": "いぬ", "meaning": "dog", "part_of_speech": "n",
        })
        self.assertTrue(all(not value for value in changed["meanings"].values()))
        self.service.finish_ai_check([self.suggestion()], [self.word])
        self.assertTrue(all(not value for value in self.service.all()[0]["meanings"].values()))
        self.service.delete(self.word["id"])
        self.assertEqual(self.service.all(), [])
        self.assertEqual(self.service._meanings(), {})

    def test_bad_ai_translation_rejected(self):
        bad = self.suggestion(meanings={"en-us": "cat"})
        with patch.object(AIService, "generate_response", return_value=json.dumps([bad])):
            with self.assertRaisesRegex(ValueError, "multilingual meanings"):
                AIService.word_suggestions([self.word], "local")
        with self.assertRaises(ApiError):
            self.service.apply_corrections([bad])
        self.assertEqual(self.service.all()[0]["word"], "猫")

    def test_ai_schema_and_translations_round_trip(self):
        with patch.object(AIService, "generate_response", return_value=json.dumps([self.suggestion()])) as generate:
            result = AIService.word_suggestions([self.word], "local")
        self.assertEqual(result[0]["meanings"], self.meanings)
        self.assertIn("Traditional Chinese", generate.call_args.args[1])
        self.assertEqual(
            set(generate.call_args.kwargs["json_format"]["items"]["properties"]["meanings"]["required"]),
            set(MEANING_LANGUAGES),
        )

    def test_old_filename_migrates_without_changing_content(self):
        root = Path(self.temp.name) / "migration"
        data = root / "Data"
        data.mkdir(parents=True)
        old = data / "word_meanings.csv"
        old.write_bytes(self.service.meanings_path.read_bytes())
        original = old.read_bytes()
        migrate_data(root)
        self.assertFalse(old.exists())
        self.assertEqual((data / "i18n_meanings.csv").read_bytes(), original)
        migrate_data(root)

    def test_filename_conflict_is_not_overwritten(self):
        root = Path(self.temp.name) / "conflict"
        data = root / "Data"
        data.mkdir(parents=True)
        old, new = data / "word_meanings.csv", data / "i18n_meanings.csv"
        old.write_text("original", encoding="utf-8")
        new.write_text("new", encoding="utf-8")
        with self.assertRaisesRegex(RuntimeError, "conflict"):
            migrate_data(root)
        self.assertEqual(old.read_text(), "original")
        self.assertEqual(new.read_text(), "new")

    def test_grammar_shares_store_and_preserves_word_translations(self):
        self.service.finish_ai_check([self.suggestion()], [self.word])
        grammar = GrammarService(Path(self.temp.name) / "grammar.csv")
        self.assertIs(grammar.lock, self.service.lock)
        item = grammar.create({"pattern": "〜たい", "connection": "動詞ます形＋たい", "meaning": "want to"})
        translated = dict(zip(MEANING_LANGUAGES, ("想要", "想要", "want to", "하고 싶다", "希望を表す")))
        suggestion = {**item, "meanings": translated, "reason": "OK", "related_words": []}
        with patch.object(AIService, "generate_response", return_value=json.dumps([suggestion])):
            parsed = AIService.grammar_suggestions([item], "local")
        result = grammar.save_ai_levels(parsed, [item])
        self.assertEqual(result[0]["meanings"], translated)
        self.assertEqual(grammar.all()[0]["meanings"], translated)
        self.assertEqual(self.service.all()[0]["meanings"], self.meanings)
        with self.assertRaises(ApiError):
            grammar.update(item["id"], {**item, "meaning": "bad update", "jlpt_level": "N6"})
        self.assertEqual(grammar.all()[0]["meanings"], translated)
        updated = grammar.update(item["id"], {**item, "meaning": "would like to"})
        self.assertTrue(all(not text for text in updated["meanings"].values()))
        grammar.save_ai_levels(parsed, [item])
        self.assertTrue(all(not text for text in grammar.all()[0]["meanings"].values()))
        grammar.delete(item["id"])
        self.assertEqual(self.service.all()[0]["meanings"], self.meanings)
        self.assertEqual(set(grammar.meaning_store.load()), {self.word["id"]})

    def test_grammar_corrections_save_meanings_only_when_applied(self):
        grammar = GrammarService(Path(self.temp.name) / "grammar.csv")
        item = grammar.create({"pattern": "〜たい", "meaning": "want to"})
        suggestion = {**item, "meaning": "want to do something", "meanings": self.meanings}
        grammar.save_ai_levels([suggestion], [item])
        self.assertTrue(all(not text for text in grammar.all()[0]["meanings"].values()))
        result = grammar.apply_corrections([suggestion])
        self.assertEqual(result[0]["meanings"], self.meanings)
        bad = {**suggestion, "meanings": {"en-us": "bad"}}
        with self.assertRaises(ApiError):
            grammar.apply_corrections([bad])
        self.assertEqual(grammar.all()[0]["meanings"], self.meanings)

    def test_overview_exposes_and_searches_translations(self):
        word = {**self.word, "word": "食べる", "reading": "たべる", "part_of_speech": "v", "meanings": self.meanings}
        result = ConjugationService.overview([word], "verb", "고양이", 1)
        self.assertEqual(result["total"], 1)
        self.assertEqual(result["rows"][0]["meanings"], self.meanings)


if __name__ == "__main__":
    unittest.main()
