PARTS_OF_SPEECH = (
    "n", "v", "adj", "adv", "pron", "det",
    "conj", "int", "num", "prt", "prefix", "suffix", "exp",
)


def validated_part_of_speech(value: object) -> str:
    if not isinstance(value, str):
        raise ValueError("part_of_speech must be a single text tag.")
    tag = value.strip().lower()
    if tag in {"adj-i", "adj-na"}:
        tag = "adj"
    if tag and tag not in PARTS_OF_SPEECH:
        raise ValueError(
            "Choose one part_of_speech tag: " + ", ".join(PARTS_OF_SPEECH) + "."
        )
    return tag
