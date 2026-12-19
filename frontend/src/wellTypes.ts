/** Hayah (17 Dec 2026): the names people see for the four well types.
 * The database keeps the short keys (يدوي / متوسط / عميق / شمسي) so old data, filters and Shopify keep working;
 * only what is shown changes. */
export const WELL_TYPE_LABELS: Record<string, string> = {
  "يدوي": "بئر بمضخة يدوية",
  "متوسط": "بئر كهربائي متوسط",
  "عميق": "بئر كهربائي كبير",
  "شمسي": "بئر بالطاقة الشمسية",
  "كهربائي": "بئر سطحي كهربائي",  // the one old electric well
};

export function wellTypeLabel(v: string | null | undefined): string {
  const k = (v || "").trim();
  return WELL_TYPE_LABELS[k] ?? k;
}
