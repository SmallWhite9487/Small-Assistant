from string import Template

from .data_paths import PROMPTS_DIR


def load_prompt(name: str, **values: str) -> str:
    path = PROMPTS_DIR / f"{name}.txt"
    try:
        text = path.read_text(encoding="utf-8").strip()
    except (OSError, UnicodeError) as error:
        raise ValueError(f"Could not read AI prompt file {path.name}: {error}") from error
    if not text:
        raise ValueError(f"AI prompt file {path.name} is empty.")
    try:
        return Template(text).substitute(values)
    except (KeyError, ValueError) as error:
        raise ValueError(f"Invalid AI prompt template {path.name}: {error}") from error
