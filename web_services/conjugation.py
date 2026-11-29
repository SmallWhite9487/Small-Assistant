from __future__ import annotations

from modules.conjugation import (
    ADJECTIVE_GROUPS, ADJECTIVE_HELP, BASE_HELP, FORM_HELP, VERB_GROUPS,
    conjugate, conjugate_adjective,
)


class ConjugationService:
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
