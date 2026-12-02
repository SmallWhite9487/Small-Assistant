import csv
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from modules.ai_service import AIService
from web_services.common import ApiError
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


if __name__ == "__main__":
    unittest.main()
