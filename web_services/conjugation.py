from __future__ import annotations

import re
import unicodedata

from modules.conjugation import (
    ADJECTIVE_GROUPS, ADJECTIVE_HELP, BASE_HELP, FORM_HELP, VERB_GROUPS,
    conjugate, conjugate_adjective, verb_group,
)


class ConjugationService:
    OVERVIEW_PAGE_SIZE = 50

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
        return {"recognized": True, "base": base, "kind": kind, "groups": payload}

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
