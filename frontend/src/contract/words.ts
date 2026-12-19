// The contract amount written out in Arabic words (Hayah, 19 Dec 2026), as on a real contract or cheque:
// "1,250.00 USD" -> «ألف ومئتان وخمسون دولاراً أمريكياً فقط لا غير». Rule-based, no AI.

const ONES = ["", "واحد", "اثنان", "ثلاثة", "أربعة", "خمسة", "ستة", "سبعة", "ثمانية", "تسعة", "عشرة",
  "أحد عشر", "اثنا عشر", "ثلاثة عشر", "أربعة عشر", "خمسة عشر", "ستة عشر", "سبعة عشر", "ثمانية عشر", "تسعة عشر"];
const TENS = ["", "", "عشرون", "ثلاثون", "أربعون", "خمسون", "ستون", "سبعون", "ثمانون", "تسعون"];
const HUNDREDS = ["", "مئة", "مئتان", "ثلاثمئة", "أربعمئة", "خمسمئة", "ستمئة", "سبعمئة", "ثمانمئة", "تسعمئة"];

/** 0..999 in words ("" for 0). */
function upTo999(n: number): string {
  const h = Math.floor(n / 100), r = n % 100;
  const parts: string[] = [];
  if (h) parts.push(HUNDREDS[h]);
  if (r) {
    if (r < 20) parts.push(ONES[r]);
    else { const o = r % 10, t = Math.floor(r / 10); parts.push(o ? `${ONES[o]} و${TENS[t]}` : TENS[t]); }
  }
  return parts.join(" و");
}

/** A count of a big unit (ألف / مليون) with the right Arabic form. */
function scaled(n: number, one: string, two: string, few: string, many: string): string {
  if (n === 1) return one;
  if (n === 2) return two;
  const r = n % 100;
  if (r >= 3 && r <= 10) return `${upTo999(n)} ${few}`;
  if (r >= 11) return `${upTo999(n)} ${many}`;
  return `${upTo999(n)} ${one}`;  // 100, 200, 101 ... take the singular
}

/** A whole number in Arabic words, up to 999,999,999. */
export function numberWords(n: number): string {
  n = Math.floor(Math.abs(n));
  if (n === 0) return "صفر";
  const m = Math.floor(n / 1e6), th = Math.floor((n % 1e6) / 1000), rest = n % 1000;
  const parts: string[] = [];
  if (m) parts.push(scaled(m, "مليون", "مليونان", "ملايين", "مليوناً"));
  if (th) parts.push(scaled(th, "ألف", "ألفان", "آلاف", "ألفاً"));
  if (rest) parts.push(upTo999(rest));
  return parts.join(" و");
}

// singular, dual, plural (3-10), accusative singular (11-99)
const CURRENCIES: Record<string, { forms: [string, string, string, string]; cents: [string, string, string, string] }> = {
  USD: { forms: ["دولار أمريكي", "دولاران أمريكيان", "دولارات أمريكية", "دولاراً أمريكياً"], cents: ["سنت", "سنتان", "سنتات", "سنتاً"] },
  GBP: { forms: ["جنيه إسترليني", "جنيهان إسترلينيان", "جنيهات إسترلينية", "جنيهاً إسترلينياً"], cents: ["بنس", "بنسان", "بنسات", "بنساً"] },
  EUR: { forms: ["يورو", "يورو", "يورو", "يورو"], cents: ["سنت", "سنتان", "سنتات", "سنتاً"] },
  SAR: { forms: ["ريال سعودي", "ريالان سعوديان", "ريالات سعودية", "ريالاً سعودياً"], cents: ["هللة", "هللتان", "هللات", "هللة"] },
  AED: { forms: ["درهم إماراتي", "درهمان إماراتيان", "دراهم إماراتية", "درهماً إماراتياً"], cents: ["فلس", "فلسان", "فلوس", "فلساً"] },
  QAR: { forms: ["ريال قطري", "ريالان قطريان", "ريالات قطرية", "ريالاً قطرياً"], cents: ["درهم", "درهمان", "دراهم", "درهماً"] },
  KWD: { forms: ["دينار كويتي", "ديناران كويتيان", "دنانير كويتية", "ديناراً كويتياً"], cents: ["فلس", "فلسان", "فلوس", "فلساً"] },
  JOD: { forms: ["دينار أردني", "ديناران أردنيان", "دنانير أردنية", "ديناراً أردنياً"], cents: ["قرش", "قرشان", "قروش", "قرشاً"] },
};

function counted(n: number, f: [string, string, string, string]): string {
  if (n === 1) return `${f[0]} واحد`;
  if (n === 2) return f[1];
  const r = n % 100;
  const noun = r >= 3 && r <= 10 ? f[2] : r >= 11 ? f[3] : f[0];
  return `${numberWords(n)} ${noun}`;
}

/** "1,250.50" + "USD" -> «ألف ومئتان وخمسون دولاراً أمريكياً وخمسون سنتاً فقط لا غير». "" when there is no amount. */
export function amountInWords(amount: string | number | null | undefined, currency = "USD"): string {
  const v = Number(String(amount ?? "").replace(/[^\d.]/g, ""));
  if (!isFinite(v) || String(amount ?? "").trim() === "") return "";
  const cur = CURRENCIES[(currency || "USD").toUpperCase()];
  const whole = Math.floor(v), cents = Math.round((v - whole) * 100);
  const main = cur ? counted(whole, cur.forms) : `${numberWords(whole)} ${(currency || "").toUpperCase()}`;
  const tail = cents ? ` و${cur ? counted(cents, cur.cents) : `${numberWords(cents)} /100`}` : "";
  return `${main}${tail} فقط لا غير`;
}
