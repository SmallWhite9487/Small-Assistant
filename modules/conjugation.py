from janome.tokenizer import Tokenizer

FORMS = (
    "ます形", "ない形", "た形", "て形", "可能形", "意志形",
    "命令形", "条件形", "受身形", "使役形",
)

# ending -> (ます, ない, た, て, 可能, 意志, 命令, 条件, 受身, 使役)
_GODAN = {
    "う": ("い", "わ", "っ", "っ", "え", "お", "え", "え"),
    "く": ("き", "か", "い", "い", "け", "こ", "け", "け"),
    "ぐ": ("ぎ", "が", "い", "い", "げ", "ご", "げ", "げ"),
    "す": ("し", "さ", "し", "し", "せ", "そ", "せ", "せ"),
    "つ": ("ち", "た", "っ", "っ", "て", "と", "て", "て"),
    "る": ("り", "ら", "っ", "っ", "れ", "ろ", "れ", "れ"),
    "む": ("み", "ま", "ん", "ん", "め", "も", "め", "め"),
    "ぶ": ("び", "ば", "ん", "ん", "べ", "ぼ", "べ", "べ"),
    "ぬ": ("に", "な", "ん", "ん", "ね", "の", "ね", "ね"),
}
_VOICED_TA = {"ぐ", "む", "ぶ", "ぬ"}
CLASSICAL_VERB_BASES = {"負く": "負ける"}

# Janome prefers verb/adverb analyses for these na-adjective headwords.
_NA_ADJECTIVE_HEADWORDS = {
    "嫌い", "きらい", "色々", "いろいろ", "当然", "とうぜん", "僅か", "わずか",
}

_tokenizer: Tokenizer | None = None


def tokenize(text: str):
    global _tokenizer
    if _tokenizer is None:
        _tokenizer = Tokenizer()
    return list(_tokenizer.tokenize(text))


def _suru(prefix: str) -> dict[str, str]:
    return dict(zip(FORMS, (
        prefix + "します", prefix + "しない", prefix + "した", prefix + "して",
        prefix + "できる", prefix + "しよう", prefix + "しろ／せよ", prefix + "すれば",
        prefix + "される", prefix + "させる",
    )))


def _kuru(prefix: str) -> dict[str, str]:
    return dict(zip(FORMS, (
        prefix + "来ます", prefix + "来ない", prefix + "来た", prefix + "来て",
        prefix + "来られる", prefix + "来よう", prefix + "来い", prefix + "来れば",
        prefix + "来られる", prefix + "来させる",
    )))


def _ichidan(base: str) -> dict[str, str]:
    stem = base[:-1]
    return dict(zip(FORMS, (
        stem + "ます", stem + "ない", stem + "た", stem + "て", stem + "られる",
        stem + "よう", stem + "ろ", stem + "れば", stem + "られる", stem + "させる",
    )))


def _godan(base: str) -> dict[str, str]:
    stem, last = base[:-1], base[-1]
    masu, nai, ta, te, potential, volitional, imperative, conditional = _GODAN[last]
    if base.endswith("行く") or base == "いく":
        ta, te = "っ", "っ"
    ta_ending = "だ" if last in _VOICED_TA or (last == "ぐ") else "た"
    te_ending = "で" if ta_ending == "だ" else "て"
    forms = dict(zip(FORMS, (
        stem + masu + "ます", stem + nai + "ない", stem + ta + ta_ending,
        stem + te + te_ending, stem + potential + "る", stem + volitional + "う",
        stem + imperative, stem + conditional + "ば", stem + nai + "れる",
        stem + nai + "せる",
    )))
    if base in ("ある", "有る"):
        forms["ない形"] = "ない"
    return forms


def verb_group(text: str) -> int | None:
    """Return the standard Japanese verb class: godan=1, ichidan=2, irregular=3."""
    text = text.strip()
    text = CLASSICAL_VERB_BASES.get(text, text)
    if text.startswith("失く"):
        text = "無" + text[1:]
    if text.endswith("出来る"):
        return 2
    if text == "す" or text.endswith("する") or text == "くる" or text.endswith("来る"):
        return 3
    for token in tokenize(text):
        if not token.part_of_speech.startswith("動詞"):
            continue
        kind = token.infl_type or ""
        if "サ変" in kind or "カ変" in kind:
            return 3
        if "一段" in kind:
            return 2
        if "五段" in kind:
            return 1
        return None
    return None


def conjugate(text: str) -> tuple[str, dict[str, str]] | None:
    """Return (dictionary form, forms) for a verb in any inflection, or None."""
    text = text.strip()
    if not text:
        return None
    text = CLASSICAL_VERB_BASES.get(text, text)
    if text.startswith("失く"):
        result = conjugate("無" + text[1:])
        if result and result[0].startswith("無く"):
            base, forms = result
            return "失" + base[1:], {name: "失" + value[1:] for name, value in forms.items()}
        return None
    if text.endswith("する") or text == "す":
        return text, _suru(text[:-2])
    if text.endswith("出来る"):
        return text, _ichidan(text)
    if text.endswith("来る") or text == "くる":
        return text, _kuru(text[:-2] if text.endswith("来る") else "")

    tokens = tokenize(text)
    for index, token in enumerate(tokens):
        if not token.part_of_speech.startswith("動詞"):
            continue
        base = token.base_form
        prefix = "".join(t.surface for t in tokens[:index])
        kind = token.infl_type
        if "サ変" in kind:
            return prefix + base, _suru(prefix + base[:-2])
        if "カ変" in kind:
            return prefix + base, _kuru(prefix + base[:-2])
        if "一段" in kind:
            return prefix + base, _ichidan(prefix + base)
        if "五段" in kind and base[-1] in _GODAN:
            return prefix + base, _godan(prefix + base)
        return None
    return None


ADJECTIVE_FORMS = (
    "丁寧形", "否定形", "過去形", "過去否定", "て形", "副詞形",
    "条件形", "たら形", "名詞化", "推量形",
)


def conjugate_na_adjective(base: str) -> tuple[str, str, dict[str, str]]:
    forms = dict(zip(ADJECTIVE_FORMS, (
        base + "です", base + "じゃない", base + "だった", base + "じゃなかった",
        base + "で", base + "に", base + "なら", base + "だったら",
        base + "さ", base + "だろう",
    )))
    return base, "な-adjective / noun", forms


def conjugate_adjective(text: str) -> tuple[str, str, dict[str, str]] | None:
    """Return (dictionary form, kind, forms) for an い-adjective, な-adjective or noun."""
    text = text.strip()
    if not text:
        return None
    headword = text
    for ending in ("です", "な", "だ", "に", "で"):
        if headword.endswith(ending):
            headword = headword[:-len(ending)]
            break
    if headword in _NA_ADJECTIVE_HEADWORDS:
        return conjugate_na_adjective(headword)
    tokens = tokenize(text)
    if not tokens:
        return None
    first = tokens[0]
    pos = first.part_of_speech.split(",")
    if pos[0] == "形容詞":
        base = first.base_form
        if not base.endswith("い"):
            return None
        stem = base[:-1]
        if base in ("いい", "良い", "かっこいい", "格好いい", "カッコいい"):
            stem = "良" if base == "良い" else base[:-2] + "よ"
            base_for_forms = base
        else:
            base_for_forms = base
        forms = dict(zip(ADJECTIVE_FORMS, (
            base_for_forms + "です", stem + "くない", stem + "かった", stem + "くなかった",
            stem + "くて", stem + "く", stem + "ければ", stem + "かったら",
            (stem + "さ") if base_for_forms not in ("いい",) else "よさ", base_for_forms + "だろう",
        )))
        return base, "い-adjective", forms
    nominal_tokens = tokens
    if tokens[-1].surface in ("な", "だ", "に", "です", "で") and tokens[-1].part_of_speech.startswith(("助詞", "助動詞")):
        nominal_tokens = tokens[:-1]
    if nominal_tokens and all(token.part_of_speech.startswith("名詞") for token in nominal_tokens):
        base = "".join(token.surface for token in nominal_tokens)
        na_adjective = "形容動詞語幹" in nominal_tokens[-1].part_of_speech
        kind = "な-adjective / noun" if na_adjective else "Noun (+ copula)"
        _, _, forms = conjugate_na_adjective(base)
        if not na_adjective:
            forms["名詞化"] = "—"
        return base, kind, forms
    return None


FORM_HELP = {
    "ます形": "Polite form. Used in everyday polite speech.\n食べます = (I) eat",
    "ない形": "Negative form. Says the action does not happen.\n食べない = (I) don't eat",
    "た形": "Past form. Says the action happened.\n食べた = (I) ate",
    "て形": "Connecting form. Joins actions, makes requests (〜てください) and continuous (〜ている).\n食べて = eat and...",
    "可能形": "Potential form. Means can / be able to do.\n食べられる = can eat",
    "意志形": "Volitional form. Means let's do / I will do.\n食べよう = let's eat",
    "命令形": "Imperative form. A blunt command.\n食べろ = Eat!",
    "条件形": "Conditional (ば) form. Means if / provided that.\n食べれば = if (you) eat",
    "受身形": "Passive form. The subject has the action done to them.\n食べられる = be eaten",
    "使役形": "Causative form. Make or let someone do it.\n食べさせる = make/let eat",
}


ADJECTIVE_HELP = {
    "丁寧形": "Polite form with です.\n高いです = it is expensive",
    "否定形": "Negative form. Says it is not so.\n高くない / 静かじゃない = is not",
    "過去形": "Past form. Says it was so.\n高かった / 静かだった = was",
    "過去否定": "Past negative. Says it was not so.\n高くなかった = was not",
    "て形": "Connecting form. Joins descriptions.\n高くて安い… / 静かで… = and",
    "副詞形": "Adverb form. Describes how an action is done.\n高く / 静かに = highly / quietly",
    "条件形": "Conditional. Means if / provided that.\n高ければ / 静かなら = if it is",
    "たら形": "Conditional (たら). Means if / when it becomes so.\n高かったら = if it is expensive",
    "名詞化": "Turns the adjective into a noun for degree.\n高さ = height",
    "推量形": "Conjecture. Means probably.\n高いだろう = it is probably expensive",
}

BASE_HELP = "Dictionary form: the original, unconjugated form you look up in a dictionary."

ADJECTIVE_GROUPS = (
    ("Everyday", ("丁寧形", "否定形", "過去形", "過去否定")),
    ("Connecting", ("て形", "副詞形", "条件形", "たら形")),
    ("Other", ("名詞化", "推量形")),
)
VERB_GROUPS = (
    ("Everyday", ("ます形", "ない形", "た形", "て形")),
    ("Meaning & intent", ("可能形", "意志形", "命令形", "条件形")),
    ("Voice", ("受身形", "使役形")),
)
