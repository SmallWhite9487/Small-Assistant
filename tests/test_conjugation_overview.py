import unittest
from types import SimpleNamespace
from unittest.mock import patch

from app import create_app
from modules.conjugation import conjugate, verb_group
from web_services.conjugation import ConjugationService


def word(text, reading, meaning, part_of_speech):
    return {"word": text, "reading": reading, "meaning": meaning, "part_of_speech": part_of_speech}


class ConjugationOverviewTests(unittest.TestCase):
    def setUp(self):
        self.words = [
            word("食べる", "たべる", "eat", "v"),
            word("高い", "たかい", "expensive", "adj-i"),
            word("静か", "しずか", "quiet", "adj-na"),
            word("大きな", "おおきな", "big", "adj-pre"),
            word("猫", "ねこ", "cat", "n"),
            word("!!!", "", "unknown", "verb"),
        ]

    def test_modes_forms_and_unavailable_words(self):
        verbs = ConjugationService.overview(self.words, "verb", "", 1)
        self.assertEqual([row["word"] for row in verbs["rows"]], ["食べる", "!!!"])
        self.assertEqual(verbs["rows"][0]["forms"]["て形"], "食べて")
        self.assertEqual(verbs["column_groups"], [0, 0, 0, 0, 1, 1, 1, 1, 2, 2])
        self.assertEqual(verbs["group_titles"], ["Everyday", "Meaning & intent", "Voice"])
        self.assertFalse(verbs["rows"][1]["recognized"])
        self.assertEqual(verbs["rows"][1]["forms"], {})

        adjectives = ConjugationService.overview(self.words, "adjective", "", 1)
        self.assertEqual([row["word"] for row in adjectives["rows"]], ["高い", "静か", "大きな"])
        self.assertEqual(adjectives["rows"][0]["forms"]["否定形"], "高くない")
        self.assertEqual(adjectives["rows"][0]["adjective_type"], "i")
        self.assertEqual(adjectives["rows"][1]["forms"]["て形"], "静かで")
        self.assertEqual(adjectives["rows"][1]["adjective_type"], "na")
        self.assertFalse(adjectives["rows"][2]["recognized"])
        self.assertEqual(adjectives["rows"][2]["adjective_type"], "")
        self.assertEqual(adjectives["rows"][2]["forms"], {})

    def test_search_and_pagination(self):
        self.assertEqual(ConjugationService.overview(self.words, "verb", "ＴＡＢＥＲＵ", 1)["total"], 0)
        self.assertEqual(ConjugationService.overview(self.words, "verb", "ＥＡＴ", 1)["rows"][0]["word"], "食べる")
        self.assertEqual(ConjugationService.overview(self.words, "adjective", "しずか", 1)["rows"][0]["word"], "静か")
        many = [word("食べる", "たべる", str(index), "v") for index in range(51)]
        first = ConjugationService.overview(many, "verb", "", 1)
        second = ConjugationService.overview(many, "verb", "", 9)
        self.assertEqual((first["total"], len(first["rows"]), first["pages"]), (51, 50, 2))
        self.assertEqual((second["page"], len(second["rows"])), (2, 1))

    def test_aru_negative(self):
        result = conjugate("ある")
        self.assertIsNotNone(result)
        self.assertEqual(result[1]["ない形"], "ない")

    def test_japanese_verb_group_classification(self):
        self.assertEqual(verb_group("書く"), 1)
        self.assertEqual(verb_group("食べる"), 2)
        self.assertEqual(verb_group("勉強する"), 3)
        self.assertEqual(verb_group("来る"), 3)
        verbs = ConjugationService.overview(self.words, "verb", "", 1)
        self.assertEqual(verbs["rows"][0]["verb_group"], 2)

    def test_api_validation_and_isolated_vocabulary(self):
        app = create_app({"TESTING": True, "SECRET_KEY": "test"}, {"words": SimpleNamespace(all=lambda: self.words)})
        client = app.test_client()
        client.set_cookie("sa_device", "ABC123")
        with client.session_transaction() as session:
            session["authenticated"] = True
        with patch("app.access_hash", return_value="a" * 64):
            response = client.get("/api/conjugation/overview?mode=adjective&query=quiet")
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.json["rows"][0]["word"], "静か")
            for query in ("mode=noun", "page=0", "page=abc", "query=" + "a" * 201):
                self.assertEqual(client.get("/api/conjugation/overview?" + query).status_code, 400)
            self.assertEqual(client.get("/conjugation-overview").status_code, 200)


if __name__ == "__main__":
    unittest.main()
