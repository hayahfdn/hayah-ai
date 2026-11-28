"""Customer phone numbers in one standard form (E.164, e.g. +962791234567).

Uses `phonenumbers`, the Python port of Google's libphonenumber. Rules (Hayah, 19 Nov 2026):
- A full international number (+.. or 00..) is kept after it is validated.
- A local number (0791234567) gets its country code only when the customer's country is
  known for sure: chosen by staff, or the same number in international form elsewhere on
  the order (Shopify's checkout phone). The country where the well is built is never used,
  because it is not the customer's country.
- An extra local 0 after the country code (+44 07...) is dropped; no other digit is removed.
- (Hayah, 28 Nov 2026) Two common checkout mistakes are repaired, only when the result is a valid number:
  the country code typed twice (+966 966 5..., +962 00962 7...) and a wrong code put in front of a full
  international number (the phone box defaulted to +44 and the customer typed 9627...: +44 9627...).
- The original text is always kept as it was typed; only the E.164 copy is added.
Result statuses: valid | needs_country | invalid | empty.
"""
from __future__ import annotations

import re

import phonenumbers
from phonenumbers import NumberParseException, PhoneNumberFormat, PhoneNumberType

# Names staff or Shopify may use for a customer's country -> ISO code.
COUNTRY_NAMES = {
    "GB": ["uk", "united kingdom", "great britain", "britain", "england", "بريطانيا", "المملكة المتحدة", "انجلترا", "إنجلترا"],
    "JO": ["jordan", "الأردن", "الاردن"],
    "SA": ["saudi arabia", "saudi", "ksa", "السعودية", "المملكة العربية السعودية"],
    "AE": ["uae", "united arab emirates", "emirates", "الإمارات", "الامارات"],
    "QA": ["qatar", "قطر"],
    "KW": ["kuwait", "الكويت"],
    "BH": ["bahrain", "البحرين"],
    "OM": ["oman", "عمان", "عُمان"],
    "EG": ["egypt", "مصر"],
    "PS": ["palestine", "فلسطين"],
    "LB": ["lebanon", "لبنان"],
    "IQ": ["iraq", "العراق"],
    "SY": ["syria", "سوريا", "سورية"],
    "YE": ["yemen", "اليمن"],
    "LY": ["libya", "ليبيا"],
    "TN": ["tunisia", "تونس"],
    "DZ": ["algeria", "الجزائر"],
    "MA": ["morocco", "المغرب"],
    "SD": ["sudan", "السودان"],
    "TR": ["turkey", "türkiye", "تركيا"],
    "US": ["usa", "united states", "america", "أمريكا", "امريكا", "الولايات المتحدة"],
    "CA": ["canada", "كندا"],
    "AU": ["australia", "أستراليا", "استراليا"],
    "DE": ["germany", "ألمانيا", "المانيا"],
    "FR": ["france", "فرنسا"],
    "NL": ["netherlands", "holland", "هولندا"],
    "BE": ["belgium", "بلجيكا"],
    "SE": ["sweden", "السويد"],
    "NO": ["norway", "النرويج"],
    "DK": ["denmark", "الدنمارك"],
    "IE": ["ireland", "أيرلندا", "ايرلندا"],
    "IT": ["italy", "إيطاليا", "ايطاليا"],
    "ES": ["spain", "إسبانيا", "اسبانيا"],
    "AT": ["austria", "النمسا"],
    "CH": ["switzerland", "سويسرا"],
    "MY": ["malaysia", "ماليزيا"],
    "PK": ["pakistan", "باكستان"],
    "IN": ["india", "الهند"],
    "BD": ["bangladesh", "بنغلاديش", "بنجلاديش"],
}
_BY_NAME = {n: code for code, names in COUNTRY_NAMES.items() for n in names}
# Countries shown first in the staff picker (Hayah's list), then the rest A-Z.
MAIN = ["GB", "JO", "SA", "AE", "QA", "KW"]

_ARABIC_DIGITS = str.maketrans("٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹", "01234567890123456789")


def country_code(value: str | None) -> str | None:
    """'UK', 'gb', 'الأردن' -> 'GB' / 'JO'. None when unknown (never guessed)."""
    v = (value or "").strip()
    if not v:
        return None
    if len(v) == 2 and v.upper() in phonenumbers.SUPPORTED_REGIONS:
        return v.upper()
    return _BY_NAME.get(v.lower())


def _clean(raw: str) -> str:
    s = raw.translate(_ARABIC_DIGITS).strip()
    s = re.sub(r"[^\d+]", "", s)            # spaces, dashes, brackets, dots
    s = s[0] + s[1:].replace("+", "") if s else s
    if s.startswith("00"):
        s = "+" + s[2:]
    return s


def _result(status: str, raw: str | None, e164: str | None = None, region: str | None = None, note: str | None = None,
            fixes: list[str] | None = None) -> dict:
    return {"status": status, "original": raw, "e164": e164, "country": region, "note": note,
            "whatsapp_ok": status == "valid", "fixes": fixes or []}


def _fixes(raw: str, s: str, e164: str | None, region_given: bool) -> list[str]:
    """What was changed to get from what the customer typed to the E.164 number (shown to staff).
    double_cc | wrong_cc | extra_zero | intl_00 | added_cc | added_plus | arabic_digits"""
    if not e164:
        return []
    out = []
    if raw.translate(_ARABIC_DIGITS) != raw:
        out.append("arabic_digits")
    t = re.sub(r"[^\d+]", "", raw.translate(_ARABIC_DIGITS))
    if t.startswith("00"):
        out.append("intl_00")
    d = re.sub(r"\D", "", t)
    try:
        num = phonenumbers.parse(e164, None)
        cc, nat = str(num.country_code), str(num.national_number)
    except NumberParseException:
        return out
    if not t.startswith("+") and not t.startswith("00"):
        if d.startswith("0") or not d.startswith(cc):
            out.append("added_cc")
        else:
            out.append("added_plus")
    if re.search(rf"^(00|\+)?{cc}0+{nat}$", t) or (t.startswith(("0", "+", "00")) and f"{cc}0{nat}" in d):
        out.append("extra_zero")
    return out


def normalize(raw: str | None, country: str | None = None, hints: list[str | None] | None = None,
              fallback_country: str | None = None) -> dict:
    """Returns {status, original, e164, country, note, whatsapp_ok}. Never raises.
    country: chosen by staff for this number. hints: the same number written internationally elsewhere
    on the order. fallback_country: the customer's own country on the order (Shopify billing address),
    used only for a local number when nothing better is known (never the country of the well)."""
    if not raw or not raw.strip():
        return _result("empty", raw)
    s = _clean(raw)
    if len(re.sub(r"\D", "", s)) < 6:
        return _result("invalid", raw, note="Too few digits")
    region = country_code(country)
    if not s.startswith("+"):
        if region:
            r = _parse(s, region, raw)
            if r["status"] == "valid" or s.startswith("0"):
                return _with_fixes(r, raw)
        # Written with the country code but without "+" or "00" (e.g. 447911123456, 962791234567):
        # a full international number on its own, so it is read as one (that is also the wa.me format).
        if not s.startswith("0") and len(s) >= 10:
            r = _parse_intl("+" + s, raw)
            if r["status"] == "valid":
                return {**r, "note": r["note"] or "Country code read from the number"}
        if region:
            return _with_fixes(_parse(s, region, raw), raw)
        region = _region_from_hints(s, hints or []) or country_code(fallback_country)
        if not region:
            return _result("needs_country", raw, note="Local number: choose the customer's country")
    if s.startswith("+"):
        return _parse_intl(s, raw)
    return _with_fixes(_parse(s, region, raw), raw)


def _with_fixes(r: dict, raw: str, extra: list[str] | None = None) -> dict:
    if r["status"] == "valid":
        r["fixes"] = (extra or []) + [f for f in _fixes(raw, _clean(raw), r["e164"], False) if f not in (extra or [])]
    return r


def _parse_intl(s: str, raw: str) -> dict:
    """+... number; when it is not valid, try the two repairs (country code twice, wrong code in front)."""
    r = _parse(s, None, raw)
    if r["status"] == "valid":
        return _with_fixes(r, raw)
    d = s[1:]
    for n in (1, 2, 3):
        cc, rest = d[:n], d[n:]
        if not phonenumbers.region_codes_for_country_code(int(cc)) or cc == "0":
            continue
        rest_digits = rest[2:] if rest.startswith("00") else rest
        if rest_digits.startswith(cc) or rest_digits.startswith("0" + cc):  # +966 966…, +962 00962…, +962 0962…
            fixed = "+" + rest_digits.lstrip("0")
            r2 = _parse(fixed, None, raw)
            if r2["status"] == "valid" and r2["e164"].lstrip("+").startswith(cc):
                return _with_fixes({**r2, "note": "Country code was typed twice"}, raw, ["double_cc"])
    for n in (1, 2, 3):
        cc, rest = d[:n], d[n:]
        if not phonenumbers.region_codes_for_country_code(int(cc)) or cc == "0":
            continue
        rest = rest[2:] if rest.startswith("00") else rest
        if rest.startswith("0") or len(rest) < 8:
            continue  # a local number after the wrong code: its country is unknown, never guessed
        r2 = _parse("+" + rest, None, raw)
        if r2["status"] == "valid":
            return _with_fixes({**r2, "note": f"Wrong country code +{cc} removed"}, raw, ["wrong_cc"])
    return r


def _parse(s: str, region: str | None, raw: str) -> dict:
    try:
        num = phonenumbers.parse(s, region)
    except NumberParseException as e:
        return _result("invalid", raw, note=str(e))
    if not phonenumbers.is_valid_number(num):
        return _result("invalid", raw, note="Not a valid number for that country")
    kind = phonenumbers.number_type(num)
    if kind in (PhoneNumberType.PREMIUM_RATE, PhoneNumberType.TOLL_FREE, PhoneNumberType.SHARED_COST):
        return _result("invalid", raw, note="Not a personal number")
    return _result("valid", raw, phonenumbers.format_number(num, PhoneNumberFormat.E164),
                   phonenumbers.region_code_for_number(num))


def _region_from_hints(local: str, hints: list[str | None]) -> str | None:
    """A local number takes the country of the same number written internationally elsewhere
    on the order (e.g. Shopify's checkout phone): same national digits, so not a guess."""
    digits = local.lstrip("0")
    for h in hints:
        if not h:
            continue
        hs = _clean(h)
        if not hs.startswith("+"):
            continue
        try:
            n = phonenumbers.parse(hs, None)
        except NumberParseException:
            continue
        if phonenumbers.is_valid_number(n) and str(n.national_number) == digits:
            return phonenumbers.region_code_for_number(n)
    return None


def apply(obj, *, hints: list[str | None] | None = None, fallback_country: str | None = None) -> None:
    """Fill customer_phone_e164 / _country / _status on a Project or Sacrifice from its
    customer_phone (kept unchanged) and the staff-chosen customer_phone_country."""
    obj.customer_phone_country = country_code(obj.customer_phone_country)
    r = normalize(obj.customer_phone, obj.customer_phone_country, hints, fallback_country)
    obj.customer_phone_status = r["status"]
    obj.customer_phone_e164 = r["e164"]
    if r["country"]:
        obj.customer_phone_country = r["country"]


def countries() -> list[dict]:
    """For the staff picker: ISO code, calling code, names."""
    out = []
    for code in sorted(phonenumbers.SUPPORTED_REGIONS):
        names = COUNTRY_NAMES.get(code, [])
        ar = next((n for n in names if re.search(r"[؀-ۿ]", n)), None)
        out.append({"code": code, "dial": f"+{phonenumbers.country_code_for_region(code)}", "ar": ar,
                    "en": names[1].title() if len(names) > 1 and code != "GB" else ("United Kingdom" if code == "GB" else None)})
    out.sort(key=lambda c: (MAIN.index(c["code"]) if c["code"] in MAIN else 99, c["code"]))
    return out
