import unittest
from unittest.mock import patch

from app import create_app
from web_services.composition import used_words


def word(text, reading="", part_of_speech="v"):
    return {"word": text, "reading": reading, "part_of_speech": part_of_speech}


class CompositionUsageTests(unittest.TestCase):
    def test_detects_conjugations_and_suru_compounds(self):
        words = [
            word("食べる", "たべる"),
            word("泳ぐ", "およぐ"),
            word("書く", "かく"),
            word("行く", "いく"),
            word("高い", "たかい", "adj"),
            word("勉強する", "べんきょうする", "vs"),
            word("来る", "くる"),
            word("飲む", "のむ"),
        ]
        text = "食べました。泳いだ。書けました。行きません。高かった。勉強しました。来ませんでした。"
        self.assertEqual(used_words({"text": text, "words": words})["matches"], list(range(7)))

    def test_readings_normalization_and_removed_words(self):
        words = [word("食べる", "たべる"), word("コーヒー", "コーヒー", "n"), word("猫", "ねこ", "n")]
        self.assertEqual(used_words({"text": "たべました。ｺｰﾋｰを飲んだ。", "words": words})["matches"], [0, 1])
        self.assertEqual(used_words({"text": "ネコがいます。", "words": words})["matches"], [2])
        self.assertEqual(used_words({"text": "", "words": words})["matches"], [])

    def test_detects_grammar_placeholders_and_inflections(self):
        patterns = ["〜たい", "〜は〜", "〜か〜か", "〜ごろ", "〜ている"]
        result = used_words({
            "text": "私は七時ごろ食べたかった。行くか行かないか。食べていました。",
            "words": [], "grammar_points": patterns,
        })
        self.assertEqual(result["grammar_matches"], [0, 1, 2, 3, 4])
        self.assertEqual(used_words({
            "text": "冷たい。話します。か。か。", "words": [], "grammar_points": patterns,
        })["grammar_matches"], [])
        self.assertEqual(used_words({
            "text": "", "words": [], "grammar_points": patterns,
        })["grammar_matches"], [])

    def test_endpoint_validates_inputs(self):
        app = create_app({"TESTING": True, "SECRET_KEY": "test"})
        client = app.test_client()
        client.set_cookie("sa_device", "ABC123")
        with client.session_transaction() as session:
            session["authenticated"] = True
        with patch("app.access_hash", return_value="a" * 64):
            response = client.post("/api/composition/used-words", json={
                "text": "書けました", "words": [word("書く", "かく")]
            })
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.json, {"matches": [0]})
            response = client.post("/api/composition/used-words", json={
                "text": "食べたかった", "words": [], "grammar_points": ["〜たい"]
            })
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.json, {"matches": [], "grammar_matches": [0]})
            for payload in (
                {"text": "a" * 20_001, "words": []},
                {"text": "x", "words": [word("x")] * 51},
                {"text": "x", "words": [{"word": ""}]},
                {"text": "x", "words": [{"word": "x", "reading": []}]},
                {"text": "x", "words": [], "grammar_points": ["〜たい"] * 21},
                {"text": "x", "words": [], "grammar_points": [""]},
            ):
                self.assertEqual(client.post("/api/composition/used-words", json=payload).status_code, 400)


if __name__ == "__main__":
    unittest.main()
