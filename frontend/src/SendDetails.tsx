// «إرسال التفاصيل» (Hayah, 19 Dec 2026): a small WhatsApp icon beside the arrow that opens the plaque. One tap
// puts the order's plaque and its details, one under the other in Hayah's order, into a WhatsApp message.
// It goes to WhatsApp in general: the person picks the chat (a group, a colleague); it never opens the
// customer's chat. Selling price only, so Employees can use it. Nothing is sent automatically.
//  - phone: the share sheet with the plaque image and the text (pick WhatsApp, then the chat)
//  - computer: WhatsApp opens with the text ready and the plaque image downloads to attach
import { MouseEvent, useState } from "react";
import { api, Project } from "./api";
import { EDITORS, useAuth } from "./App";
import { useI18n } from "./i18n";
import { toast } from "./ui";
import { allFlags, exportPng, flagArabic, flagFor } from "./plaque/render";
import { latestSacrificeDesign, latestWellDesign } from "./plaque/latest";
import { isPhoneDevice, WaIcon } from "./plaque/flow";
import { downloadBlob } from "./plaque/photos";
import { orderLabel } from "./ShopifyNo";
import { designFor, suqyaPng } from "./suqya/render";
import { sendAr } from "./i18n-send";

export type OrderKind = "well" | "sacrifice" | "suqya";
interface Summary {
  kind: OrderKind; number: number; main: string | null; extras: string | null; country: string | null; sale_price: string | null;
  currency: string; sales_source: string | null; shopify_order: string | null; phone: string | null;
}

const price = (v: string | null, cur: string) => {
  const n = Number(v);
  if (v == null || v === "" || isNaN(n)) return "";
  const s = n.toLocaleString("en-US", { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 });
  return (cur || "USD").toUpperCase() === "USD" ? `$${s}` : `${s} ${cur.toUpperCase()}`;
};
const phoneText = (p: string | null) => {
  const v = (p || "").trim();
  if (!v) return "";
  return v.startsWith("+") ? v : /^00/.test(v) ? `+${v.slice(2)}` : v;
};

/** The message, one line per item in Hayah's order. Empty items show «—» so every message has the same shape. */
export function detailsText(s: Summary, country: string): string {
  const t = (k: string) => sendAr[k];  // always Arabic, like Hayah's list
  const LRM = "\u200E";  // keeps +44… and #1444 reading left to right inside the Arabic message
  const rows: [string, string][] = [
    [t("sd_no"), String(s.number)],
    [t("sd_main"), s.main || ""],
    [t("sd_extras"), (s.extras || "").replace(/\s*,\s*/g, "، ")],
    [t("sd_country"), country],
    [t("sd_price"), price(s.sale_price, s.currency)],
    [t("sd_source"), s.sales_source || ""],
    [t("sd_shopify"), orderLabel(s.shopify_order) ? LRM + orderLabel(s.shopify_order) : ""],
    [t("sd_phone"), phoneText(s.phone) ? LRM + phoneText(s.phone) : ""],
  ];
  return rows.map(([k, v]) => `${k}: ${v.trim() || "—"}`).join("\n");
}

async function plaqueFile(kind: OrderKind, no: number | string): Promise<{ file: File | null; flags: string[] }> {
  try {
    if (kind === "suqya") {
      const [o, bgs] = await Promise.all([api<any>(`/api/suqya/${no}`), api<{ id: string; src: string }[]>("/api/suqya/backgrounds").catch(() => [])]);
      const d = designFor(o);
      const blob = await suqyaPng({ ...d, bg_src: bgs.find((b) => b.id === d.bg)?.src }, 1.5);
      return { file: new File([blob], `suqya-${no}.png`, { type: "image/png" }), flags: [] };
    }
    const d = kind === "well" ? await latestWellDesign(await api<Project>(`/api/projects/${no}`)) : await latestSacrificeDesign(no);
    const blob = await exportPng({ ...d, size: "digital" });
    return { file: new File([blob], `${kind === "well" ? "plaque" : "sacrifice-plaque"}-${no}.png`, { type: "image/png" }), flags: allFlags(d) };
  } catch { return { file: null, flags: [] }; }
}

/** The icon. kind + no is enough: it reads everything else when tapped. */
export default function SendDetails({ kind, no, big }: { kind: OrderKind; no: number | string; big?: boolean }) {
  const { t } = useI18n();
  const { can } = useAuth();
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState<{ files: File[]; text: string } | null>(null);
  if (!can(...EDITORS)) return null;
  const label = `${t("sd_send")} ${no}`;
  const stop = (e: MouseEvent) => e.stopPropagation();
  const share = (r: { files: File[]; text: string }) => (navigator as any).share(r.files.length ? { files: r.files, text: r.text } : { text: r.text });
  const go = async (e: MouseEvent) => {
    e.stopPropagation(); e.preventDefault();
    if (busy) return;
    const nav: any = navigator;
    const phone = isPhoneDevice() && !!nav.share;
    if (phone && ready) {
      try { await share(ready); setReady(null); } catch (er: any) { if (er?.name !== "AbortError") toast(er.message); }
      return;
    }
    // a computer: open the WhatsApp window inside the tap, then fill it in once the details are read
    const win = !phone ? window.open("about:blank", "_blank") : null;
    setBusy(true);
    try {
      const [s, pl] = await Promise.all([api<Summary>(`/api/plaques/summary/${kind}/${no}`), plaqueFile(kind, no)]);
      const country = kind === "suqya" ? s.country || "" : flagArabic(flagFor(s.country)) || s.country || pl.flags.map(flagArabic).filter(Boolean).join(" و ");
      const text = detailsText(s, country);
      const files = pl.file ? [pl.file] : [];
      if (phone) {
        const r = { files: files.length && nav.canShare?.({ files }) ? files : [], text };
        try { await share(r); }
        catch (er: any) {
          if (er?.name === "AbortError") return;
          setReady(r); toast(t("cert_tap_again"));  // the tap expired while the plaque was being drawn
        }
        return;
      }
      const link = `https://web.whatsapp.com/send?text=${encodeURIComponent(text)}`;
      if (win) { win.opener = null; win.location.href = link; } else window.open(link, "_blank", "noopener");
      if (pl.file) downloadBlob(pl.file, pl.file.name);
      toast(pl.file ? t("sd_done_dl") : t("sd_done"));
    } catch (er: any) { win?.close(); toast(er.message); } finally { setBusy(false); }
  };
  return (
    <button type="button" className={`send-ico${ready ? " ready" : ""}${big ? " big" : ""}`} title={ready ? t("cert_tap_again") : `${label} · ${t("sd_help")}`}
      aria-label={label} onClick={go} onDoubleClick={stop} onMouseDown={stop} disabled={busy}>
      {busy ? <span aria-hidden="true">…</span> : <WaIcon />}
    </button>
  );
}
