// «إرسال التفاصيل» (Hayah, 19 Dec 2026): a small WhatsApp icon beside the arrow that opens the plaque. One tap
// puts the order's plaque and its details, one under the other in Hayah's order, into a WhatsApp message.
// It goes to WhatsApp in general: the person picks the chat (a group, a colleague); it never opens the
// customer's chat. Selling price only, so Employees can use it. Nothing is sent automatically.
//  - phone: the share sheet with the plaque image and the text (pick WhatsApp, then the chat)
//  - computer: WhatsApp opens with the text ready and the plaque image downloads to attach
import { MouseEvent, useEffect, useRef, useState } from "react";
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

/** The message (Hayah, 19 Dec 2026): values only, one per line, in this order; an empty item is left out.
 *    number / type / (add-ons) / country (from the plaque's flag) / price / source / #Shopify / phone */
export function detailsText(s: Summary, country: string): string {
  const LRM = "\u200E";  // keeps +44… and #1444 reading left to right inside an Arabic message
  const shop = orderLabel(s.shopify_order), tel = phoneText(s.phone);
  return [String(s.number), s.main || "", (s.extras || "").replace(/\s*,\s*/g, "، "), country, price(s.sale_price, s.currency),
    s.sales_source || "", shop ? LRM + shop : "", tel ? LRM + tel : ""]
    .map((v) => v.trim()).filter((v) => v && v !== LRM).join("\n");
}

/** Hayah (20 Dec 2026): the country is always there, read from the flag(s) on the plaque; the order's country only if the plaque has none. */
function countryOf(kind: OrderKind, s: Summary, flags: string[]): string {
  if (kind === "suqya") return "";  // always Mecca, so no location (Hayah, 31 Dec 2026)
  return flags.map(flagArabic).filter(Boolean).join(" و ") || flagArabic(flagFor(s.country)) || s.country || "";
}

async function plaqueFlags(kind: OrderKind, no: number | string): Promise<string[]> {
  try {
    const d = kind === "well" ? await latestWellDesign(await api<Project>(`/api/projects/${no}`)) : await latestSacrificeDesign(no);
    return allFlags(d);
  } catch { return []; }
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

type Mode = "both" | "image";
type Ready = { files: File[]; text: string };

const CopyIcon = () => (
  <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <rect x="9" y="9" width="11" height="11" rx="2" /><path d="M5 15V6a2 2 0 0 1 2-2h9" />
  </svg>
);

/** Copies text inside the tap even though the details are read afterwards (Safari needs the promise form). */
async function copyText(get: Promise<string>) {
  const CI = (window as any).ClipboardItem;
  if (CI && navigator.clipboard?.write) {
    try { await navigator.clipboard.write([new CI({ "text/plain": get.then((t) => new Blob([t], { type: "text/plain" })) })]); return; } catch { /* below */ }
  }
  await navigator.clipboard.writeText(await get);
}

/** The icons. kind + no is enough: they read everything else when tapped.
 *  WhatsApp icon (Hayah, 20 Dec 2026): a small choice, "plaque with the details" or "plaque only".
 *  Copy icon: one tap copies the details (values only, one per line) to paste anywhere. */
export default function SendDetails({ kind, no, big }: { kind: OrderKind; no: number | string; big?: boolean }) {
  const { t } = useI18n();
  const { can } = useAuth();
  const [busy, setBusy] = useState(false);
  const [menu, setMenu] = useState(false);
  const [ready, setReady] = useState<Ready | null>(null);
  const box = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!menu) return;
    const close = (e: Event) => { if (!box.current?.contains(e.target as Node)) setMenu(false); };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [menu]);
  if (!can(...EDITORS)) return null;
  const label = `${t("sd_send")} ${no}`;
  const stop = (e: MouseEvent) => e.stopPropagation();
  const share = (r: Ready) => (navigator as any).share(r.files.length ? (r.text ? { files: r.files, text: r.text } : { files: r.files }) : { text: r.text });
  const details = async () => {
    const s = await api<Summary>(`/api/plaques/summary/${kind}/${no}`);
    return detailsText(s, countryOf(kind, s, kind === "suqya" ? [] : await plaqueFlags(kind, no)));
  };

  const run = async (mode: Mode) => {
    setMenu(false);
    if (busy) return;
    const nav: any = navigator;
    const phone = isPhoneDevice() && !!nav.share;
    if (phone && ready) {
      try { await share(ready); setReady(null); } catch (er: any) { if (er?.name !== "AbortError") toast(er.message); }
      return;
    }
    const plaque = plaqueFile(kind, no);
    // a computer, plaque only: the image goes on the clipboard inside the tap, ready to paste into WhatsApp
    const clip = !phone && mode === "image" && (window as any).ClipboardItem && navigator.clipboard?.write
      ? navigator.clipboard.write([new (window as any).ClipboardItem({ "image/png": plaque.then((p) => p.file || Promise.reject(new Error("no plaque"))) })]).then(() => true, () => false)
      : Promise.resolve(false);
    // a computer: open the WhatsApp window inside the tap, then fill it in once the details are read
    const win = !phone ? window.open("about:blank", "_blank") : null;
    setBusy(true);
    try {
      const [s, pl] = await Promise.all([mode === "both" ? api<Summary>(`/api/plaques/summary/${kind}/${no}`) : Promise.resolve(null), plaque]);
      let text = "";
      if (s) {
        text = detailsText(s, countryOf(kind, s, pl.flags));
      }
      const files = pl.file ? [pl.file] : [];
      if (mode === "image" && !files.length) throw new Error(t("sd_no_plaque"));
      if (phone) {
        const r = { files: files.length && nav.canShare?.({ files }) ? files : [], text };
        try { await share(r); }
        catch (er: any) {
          if (er?.name === "AbortError") return;
          setReady(r); toast(t("cert_tap_again"));  // the tap expired while the plaque was being drawn
        }
        return;
      }
      const link = text ? `https://web.whatsapp.com/send?text=${encodeURIComponent(text)}` : "https://web.whatsapp.com/";
      if (win) { win.opener = null; win.location.href = link; } else window.open(link, "_blank", "noopener");
      if (mode === "image") {
        if (await clip) toast(t("sd_img_copied"));
        else { downloadBlob(pl.file!, pl.file!.name); toast(t("sd_img_dl")); }
      } else {
        if (pl.file) downloadBlob(pl.file, pl.file.name);
        toast(pl.file ? t("sd_done_dl") : t("sd_done"));
      }
    } catch (er: any) { win?.close(); toast(er.message); } finally { setBusy(false); }
  };

  const copy = async (e: MouseEvent) => {
    e.stopPropagation(); e.preventDefault();
    try { await copyText(details()); toast(t("sd_copied")); } catch (er: any) { toast(er?.message || t("sd_copy_fail")); }
  };

  const open = (e: MouseEvent) => {
    e.stopPropagation(); e.preventDefault();
    if (ready) { run("both"); return; }
    setMenu((m) => !m);
  };
  const pick = (mode: Mode) => (e: MouseEvent) => { e.stopPropagation(); e.preventDefault(); run(mode); };
  return (
    <span className="send-wrap" ref={box} onClick={stop} onDoubleClick={stop} onMouseDown={stop}>
      <button type="button" className={`send-ico${ready ? " ready" : ""}${big ? " big" : ""}`} title={ready ? t("cert_tap_again") : `${label} · ${t("sd_help")}`}
        aria-label={label} aria-haspopup="menu" aria-expanded={menu} onClick={open} disabled={busy}>
        {busy ? <span aria-hidden="true">…</span> : <WaIcon />}
      </button>
      <button type="button" className={`send-ico copy-ico${big ? " big" : ""}`} title={`${t("sd_copy")} ${no}`} aria-label={`${t("sd_copy")} ${no}`} onClick={copy}>
        <CopyIcon />
      </button>
      {menu && (
        <span className="send-menu" role="menu">
          <button type="button" role="menuitem" onClick={pick("both")}>{t("sd_both")}</button>
          <button type="button" role="menuitem" onClick={pick("image")}>{t("sd_image")}</button>
        </span>
      )}
    </span>
  );
}
