from __future__ import annotations

import re
import unicodedata

from modules.conjugation import (
    ADJECTIVE_GROUPS, ADJECTIVE_HELP, BASE_HELP, CLASSICAL_VERB_BASES, FORM_HELP, VERB_GROUPS,
    conjugate, conjugate_adjective, conjugate_na_adjective, tokenize, verb_group,
)


def _quiz_pair(text: str, kana: str = "") -> str:
    if not kana:
        kana = "".join(token.reading if token.reading != "*" else token.surface for token in tokenize(text))
    kana = "".join(chr(ord(char) - 0x60) if "ァ" <= char <= "ヶ" else char for char in kana)
    if kana == text or not re.fullmatch(r"[ぁ-ゖー]+", kana):
        return text
    return text + "|" + kana


def _quiz_pairs(forms: dict[str, str], kana: str, kuru: bool) -> dict[str, str]:
    # Preserve the saved stem reading instead of re-guessing homophones.
    base = forms["dictionary"]
    kana = "".join(chr(ord(char) - 0x60) if "ァ" <= char <= "ヶ" else char for char in kana)
    pairs = {}
    for name, value in forms.items():
        hint = ""
        if kana:
            if kuru and name != "dictionary" and kana.endswith("くる"):
                hint = kana[:-2] + {"polite": "きます", "te": "きて", "ta": "きた", "nai": "こない"}[name]
            else:
                index = 0
                while index < min(len(base), len(value)) and base[index] == value[index]:
                    index += 1
                suffix = base[index:]
                if not suffix:
                    hint = kana + value[index:]
                elif kana.endswith(suffix):
                    hint = kana[:-len(suffix)] + value[index:]
        pairs[name] = _quiz_pair(value, hint)
    return pairs


class ConjugationService:
    OVERVIEW_PAGE_SIZE = 50

    @staticmethod
    def quiz_items(words: list[dict]) -> dict:
        items = []
        seen = set()
        skipped = 0
        for word in words:
            tags = re.split(r"[\s,;/|]+", word.get("part_of_speech", "").strip().casefold())
            adjective = any(tag in {"adj", "adjective", "adj-i", "adj-na"} for tag in tags)
            verb = any(tag in {"v", "verb", "v1", "vi", "vt", "vs"} or tag.startswith("v5") for tag in tags)
            if not (adjective or verb):
                continue
            text = word.get("word", "").strip()
            kana = word.get("reading", "").strip()
            if verb and not adjective and "vs" in tags and not text.endswith("する"):
                text += "する"
                if kana:
                    kana += "する"
            if not text or len(text) > 100:
                skipped += 1
                continue
            aliases = {}
            kuru = False
            if adjective:
                result = conjugate_adjective(text)
                if "adj-na" in tags and (not result or result[0] == text):
                    result = conjugate_na_adjective(text)
                if not result or result[0] != text or ("adj-i" in tags and result[1] != "い-adjective"):
                    skipped += 1
                    continue
                base, kind, forms = result
                group = "i" if kind == "い-adjective" else "na"
                dictionary = base if group == "i" else base + "だ"
                dictionary_kana = kana + ("だ" if group == "na" else "") if kana else ""
                plain = {
                    "dictionary": dictionary, "polite": forms["丁寧形"],
                    "te": forms["て形"], "ta": forms["過去形"], "nai": forms["否定形"],
                }
                rule = "ii" if group == "i" and base in {"いい", "かっこいい", "格好いい", "カッコいい"} else group
                rules = {form: rule for form in ("te", "ta", "nai")}
                rules["dictionary"] = group
                if group == "na":
                    aliases = {
                        "dictionary": [base, kana] if kana else [base],
                        "nai": _quiz_pair(base + "ではない", kana + "ではない" if kana else "").split("|"),
                    }
            else:
                result = conjugate(text)
                group = verb_group(text)
                if not result or result[0] != text or group not in {1, 2, 3}:
                    skipped += 1
                    continue
                base, forms = result
                if group == 3 and not (base.endswith("する") or base.endswith("来る") or base == "くる"):
                    skipped += 1
                    continue
                dictionary_kana = kana
                plain = {
                    "dictionary": base, "polite": forms["ます形"],
                    "te": forms["て形"], "ta": forms["た形"], "nai": forms["ない形"],
                }
                if group == 3:
                    sound = "suru" if base.endswith("する") else "kuru"
                    kuru = sound == "kuru"
                elif group == 2:
                    sound = "ichidan"
                elif base.endswith("行く") or base == "いく":
                    sound = "iku"
                else:
                    sound = {"う": "u", "つ": "u", "る": "u", "む": "m", "ぶ": "m", "ぬ": "m",
                             "く": "k", "ぐ": "g", "す": "s"}[base[-1]]
                negative = (
                    "aru" if base in {"ある", "有る"} else "u" if group == 1 and base.endswith("う")
                    else "a" if group == 1 else sound
                )
                rules = {"te": sound, "ta": sound, "nai": negative,
                         "dictionary": "godan" if group == 1 else sound}
            key = (plain["dictionary"], group)
            if key in seen:
                continue
            seen.add(key)
            items.append({
                **_quiz_pairs(plain, dictionary_kana, kuru),
                "id": word["id"], "word": word["word"], "kind": "adjective" if adjective else "verb",
                "group": group, "rules": rules, "aliases": aliases,
            })
        return {"items": items, "skipped": skipped}

    @staticmethod
    def payload(text: str, mode: int) -> dict:
        text = text.strip()
        if not text:
            return {"recognized": False}
        if mode == 1:
            result = conjugate_adjective(text)
        else:
            result = conjugate(text)
        if result is None:
            return {"recognized": False}
        if mode == 1:
            base, kind, forms = result
            groups, helps = ADJECTIVE_GROUPS, ADJECTIVE_HELP
        else:
            base, forms = result
            kind = None
            groups, helps = VERB_GROUPS, FORM_HELP
        forms = {**forms, "原形": base}
        payload = []
        for index, (title, names) in enumerate(groups):
            entries = [
                {"name": name, "value": forms.get(name, "—"), "help": helps.get(name, "")}
                for name in names
            ]
            if index == len(groups) - 1:
                entries.append({"name": "原形", "value": base, "help": BASE_HELP})
            payload.append({"title": title, "forms": entries})
        return {
            "recognized": True, "base": base, "kind": kind, "groups": payload,
            "modernized_from": text if mode != 1 and text in CLASSICAL_VERB_BASES else "",
        }

    @staticmethod
    def overview(words: list[dict], mode: str, query: str, page: int) -> dict:
        groups = VERB_GROUPS if mode == "verb" else ADJECTIVE_GROUPS
        columns = [name for _, names in groups for name in names]
        column_groups = [
            group_index
            for group_index, (_, names) in enumerate(groups)
            for _ in names
        ]
        normalized_query = unicodedata.normalize("NFKC", query.strip()).casefold()
        selected = []
        for word in words:
            tags = re.split(r"[\s,;/|]+", word.get("part_of_speech", "").strip().casefold())
            is_verb = any(tag in {"v", "verb", "v1", "vi", "vt"} or tag.startswith("v5") for tag in tags)
            is_adjective = any(tag in {"adj", "adjective"} or tag.startswith("adj-") for tag in tags)
            if not (is_verb if mode == "verb" else is_adjective):
                continue
            searchable = " ".join([*(word.get(key, "") for key in ("word", "reading", "meaning")),
                                   *word.get("meanings", {}).values()])
            if normalized_query not in unicodedata.normalize("NFKC", searchable).casefold():
                continue
            selected.append((word, tags))

        pages = max(1, (len(selected) + ConjugationService.OVERVIEW_PAGE_SIZE - 1) // ConjugationService.OVERVIEW_PAGE_SIZE)
        page = min(page, pages)
        start = (page - 1) * ConjugationService.OVERVIEW_PAGE_SIZE
        rows = []
        for word, tags in selected[start:start + ConjugationService.OVERVIEW_PAGE_SIZE]:
            text = word.get("word", "").strip()
            prenominal_only = mode == "adjective" and "adj-pre" in tags and not any(
                tag in {"adj", "adjective", "adj-i", "adj-na"} for tag in tags
            )
            result = ConjugationService.payload(text, 0 if mode == "verb" else 1) if text and len(text) <= 100 and not prenominal_only else {"recognized": False}
            kind = result.get("kind") or ""
            adjective_type = (
                "i" if kind == "い-adjective" or "adj-i" in tags
                else "na" if kind.startswith("な-adjective") or "adj-na" in tags
                else ""
            )
            forms = {
                form["name"]: form["value"]
                for group in result.get("groups", [])
                for form in group["forms"]
                if form["name"] in columns
            }
            rows.append({
                "word": word.get("word", ""),
                "reading": word.get("reading", ""),
                "meaning": word.get("meaning", ""),
                "meanings": word.get("meanings", {}),
                "recognized": result["recognized"],
                "base": result.get("base", ""),
                "modernized_from": result.get("modernized_from", ""),
                "verb_group": verb_group(text) if mode == "verb" and result["recognized"] else None,
                "adjective_type": adjective_type,
                "forms": forms,
            })
        return {
            "columns": columns,
            "column_groups": column_groups,
            "group_titles": [title for title, _ in groups],
            "rows": rows,
            "total": len(selected),
            "page": page,
            "pages": pages,
        }
