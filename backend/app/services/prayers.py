"""Which prayer a plaque gets, from clear words in the dedication only (no AI, no guessing).

Mirrors classifyDua() in frontend/src/plaque/render.ts; keep the two in step.
sure=False means gender or living/deceased is not clear: the draft uses a neutral prayer and
lists 'gender_state' as missing, so an employee confirms it before the plaque goes forward.
"""
from __future__ import annotations

import re

_F = r"(?:والدتي|امي|أمي|جدتي|زوجتي|ابنتي|بنتي|اختي|أختي|خالتي|عمتي)"
_M = r"(?:ابي|أبي|جدي|زوجي|ابني|اخي|أخي|خالي|عمي)"
_RULES: list[tuple[str, str, bool]] = [
    (r"^فاعلة (ال)?خير", "anon_f", True),
    (r"^فاعل (ال)?خير", "anon_m", True),
    (r"أرواح|ارواح|موتانا|موتى|المرحومين|المرحومون|الأموات|الاموات|المتوفين|رحمهم الله|روح والدي(ه|ها|نا|ّ)", "dead_group", True),
    (rf"المرحومة|المرحومه|المغفور لها|الفقيدة|المتوفاة|رحمها الله|روح {_F}", "dead_f", True),
    (rf"المرحوم|المغفور له|الفقيد|المتوفى|رحمه الله|روح {_M}", "dead_m", True),
    (r"روح|وفاة|متوفى|متوفي", "dead_neutral", False),
    (r"عائلة|عائله|أسرة|اسرة|^آل |والديه|والديها|والدينا|وأولاده|واولاده|وأهله|واهله|وأهلها|واهلها", "living_group", True),
    (rf"^(أم|ام|السيدة|الحاجة|الأخت|الاخت|الآنسة|الانسة|الدكتورة|المهندسة|الطفلة|المولودة) |{_F}", "living_f", True),
    (rf"^(أبو|ابو|السيد|الحاج|الأخ|الاخ|الدكتور|المهندس|الطفل|المولود|الشيخ) |{_M}", "living_m", True),
]
_TASHKEEL = re.compile(r"[ً-ْ]")
ANON_RE = re.compile(r"^فاعل[ةه]?\s+(ال)?خير")  # «فاعل خير»: an anonymous donor

# gender: male | female | group | None ; state: living | deceased | None
FACTS = {
    "living_m": ("male", "living"), "living_f": ("female", "living"), "living_group": ("group", "living"),
    "dead_m": ("male", "deceased"), "dead_f": ("female", "deceased"), "dead_group": ("group", "deceased"),
    "anon_m": ("male", "living"), "anon_f": ("female", "living"),
    "dead_neutral": (None, "deceased"), "neutral": (None, None),
}


def classify(text: str | None) -> dict:
    n = re.sub(r"\s+", " ", _TASHKEEL.sub("", text or "")).strip()
    kind, sure = "neutral", False
    typed = find_dua(text)  # a prayer typed in the name is the clearest sign of all
    if typed:
        kind, sure = typed["kind"], typed["sure"]
    elif n:
        for pattern, k, s in _RULES:
            if re.search(pattern, n):
                kind, sure = k, s
                break
    gender, state = FACTS[kind]
    return {"kind": kind, "sure": sure, "gender": gender, "state": state}


def kind_for(gender: str | None, state: str | None, anonymous: bool = False) -> str | None:
    """The prayer for facts an employee confirmed. None if still incomplete."""
    if anonymous:
        return "anon_f" if gender == "female" else "anon_m"
    if not gender or not state:
        return None
    return {("male", "living"): "living_m", ("female", "living"): "living_f", ("group", "living"): "living_group",
            ("male", "deceased"): "dead_m", ("female", "deceased"): "dead_f", ("group", "deceased"): "dead_group"}[(gender, state)]


# ---------------------------------------------------------------- the prayer typed inside a name
# Hayah (4 Dec 2026): customers often type the prayer inside the name field ("والدي محمد رحمه الله",
# "أمي (حفظها الله)", "خالد - حفظه اللّه"). These find حفظه/حفظها/حفظهم الله and رحمه/رحمها/رحمهم الله
# however they are written: with or without tashkeel or tatweel, ة for ه, no space or extra spaces,
# in brackets or after a dash, ﷲ, أ/إ before الله. Mirrors DUA_* in frontend/src/plaque/render.ts.
_MARK = r"[ؐ-ًؚ-ٰٟۖ-ۭـ]"


def tolerant(pattern: str) -> str:
    """Lets tashkeel and tatweel sit after any Arabic letter of the pattern (or after a [letter class])."""
    out, cls = [], None
    for ch in pattern:
        if cls is not None:
            cls += ch
            if ch == "]":
                out.append(f"(?:{cls}{_MARK}*)")
                cls = None
        elif ch == "[":
            cls = ch
        elif "\u0621" <= ch <= "\u064A":
            out.append(f"(?:{ch}{_MARK}*)")
        else:
            out.append(ch)
    return "".join(out)


_ALLAH = r"(?:[اأإآ]لل[هةہ]|ﷲ)"  # the alef is needed, so "رحمهالله" reads رحمه + الله
_SEP = r"[\s\-–—_ـ]*"
_DUA_CORE = (rf"(?:(?P<rw>رحم[ةه]){_SEP}{_ALLAH}\s*(?P<rwf>عليهما|عليهم|عليها|عليه)"
             rf"|ي?(?P<stem>رحم|حفظ)(?P<suf>هما|هم|ها|هن|ه|ة){_SEP}{_ALLAH}(?:\s*تعال[ىي])?)")
_DUA_RE = re.compile(r"(?<![ء-ي])" + tolerant(_DUA_CORE) + r"(?![ء-ي])")
_DUA_STRIP = re.compile(r"[\s(\[{«\"'\-–—_،,:]*(?<![ء-ي])" + tolerant(_DUA_CORE)
                        + tolerant(r"(?:\s+و(?:غفر|رحم)\s*(?:لهما|لهم|لها|له))?") + r"(?![ء-ي])[\s)\]}»\"'\-–—_،,.]*")
_MARKS_RE = re.compile(_MARK)
SHORT = {"living_m": "حفظه الله", "living_f": "حفظها الله", "living_group": "حفظهم الله",
         "dead_m": "رحمه الله", "dead_f": "رحمها الله", "dead_group": "رحمهم الله", "dead_neutral": "رحمة الله"}


def _kind_of(m: re.Match) -> str:
    g = {k: _MARKS_RE.sub("", v) if v else v for k, v in m.groupdict().items()}
    if g.get("rw"):
        return {"عليه": "dead_m", "عليها": "dead_f"}.get(g["rwf"], "dead_group")
    suf = g["suf"]
    if g["stem"] == "حفظ":
        return {"ه": "living_m", "ة": "living_m", "ها": "living_f"}.get(suf, "living_group")
    return {"ه": "dead_m", "ة": "dead_neutral", "ها": "dead_f"}.get(suf, "dead_group")


def find_dua(text: str | None) -> dict | None:
    """The prayer typed in a name: {"kind", "sure", "phrase"} (phrase = standard spelling), or None.
    Several prayers: all living -> group, all deceased -> group, mixed -> not sure."""
    kinds = [_kind_of(m) for m in _DUA_RE.finditer(text or "")]
    if not kinds:
        return None
    uniq = list(dict.fromkeys(kinds))
    if len(uniq) == 1:
        kind = uniq[0]
    elif all(k.startswith("living") for k in uniq):
        kind = "living_group"
    elif all(k.startswith("dead") for k in uniq):
        kind = "dead_group"
    else:
        return {"kind": "neutral", "sure": False, "phrase": None}
    return {"kind": kind, "sure": kind != "dead_neutral", "phrase": SHORT[kind]}


def strip_dua(text: str | None) -> str:
    """The name without the typed prayer(s), brackets and dashes around them."""
    lines = [re.sub(r"\s+", " ", _DUA_STRIP.sub(" ", ln)).strip(" -–—_ـ،,:") for ln in (text or "").split("\n")]
    return "\n".join(ln for ln in lines if ln)


def split_dua(text: str | None) -> tuple[str, str | None]:
    """("والدي محمد", "رحمه الله") from "والدي محمد (رحمه اللّه)"; (text, None) when there is no prayer."""
    f = find_dua(text)
    if not f or not f["phrase"]:
        return (text or "").strip(), None
    return strip_dua(text), f["phrase"]


def separate(obj, name_field: str = "donor_name", dua_field: str = "dua") -> bool:
    """Moves a prayer typed in the name into the prayer field (سقيا): "والدي (رحمه الله)" -> name
    "والدي", prayer "رحمه الله". The prayer in the name wins: it is what the customer wrote."""
    name, phrase = split_dua(getattr(obj, name_field, None))
    if not phrase:
        return False
    setattr(obj, name_field, name or None)
    setattr(obj, dua_field, phrase)
    return True
