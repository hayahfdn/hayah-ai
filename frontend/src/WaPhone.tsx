// The small green WhatsApp icon shown beside a customer's phone number (Hayah, 2026-11-22).
// Tapping it opens the customer's chat in the WhatsApp app (wa.me), in a new tab or the app.
// It uses the cleaned international number (E.164, from services/phones.py); when the number
// is missing or needs its country, the icon is greyed out with the reason.
// 28 Nov 2026 (Hayah): straight into the WhatsApp app, not a web page first: the tap opens
// whatsapp://send (the installed app on the phone or computer); only when no app answers within
// a moment does it fall back to wa.me (WhatsApp Web).
import type { MouseEvent } from "react";
import { useI18n } from "./i18n";
import { WaIcon, waProblem } from "./plaque/flow";
import "./wa-phone.css";

/** wa.me link for an E.164 number ("+962 79…" → https://wa.me/96279…), or null if it is too short. */
export const waMe = (e164: string | null | undefined) => {
  const digits = (e164 || "").replace(/\D/g, "");
  return digits.length >= 8 ? `https://wa.me/${digits}` : null;
};

/** whatsapp://send link: opens the WhatsApp app itself on the chat with this number. */
export const waApp = (e164: string | null | undefined, text?: string) => {
  const digits = (e164 || "").replace(/\D/g, "");
  return digits.length >= 8 ? `whatsapp://send?phone=${digits}${text ? `&text=${encodeURIComponent(text)}` : ""}` : null;
};

/** Opens the chat in the WhatsApp app; if no app takes the link (not installed), opens wa.me instead. */
export function openWhatsApp(e164: string | null | undefined, e?: MouseEvent) {
  const app = waApp(e164), web = waMe(e164);
  if (!app || !web) return;
  e?.preventDefault();
  e?.stopPropagation();
  let left = false;
  const away = () => { left = true; };
  window.addEventListener("blur", away, { once: true });
  document.addEventListener("visibilitychange", away, { once: true });
  window.location.href = app;
  window.setTimeout(() => {
    window.removeEventListener("blur", away);
    document.removeEventListener("visibilitychange", away);
    if (!left && !document.hidden) window.open(web, "_blank", "noopener");
  }, 1600);
}

export function WaPhoneIcon({ e164, status }: { e164: string | null | undefined; status?: string | null }) {
  const { t } = useI18n();
  const link = waMe(e164);
  if (!link) {
    const why = waProblem(t, e164, status) || t("wa_chat_missing");
    return <span className="wa-phone off" title={why} aria-label={why}><WaIcon /></span>;
  }
  return <a className="wa-phone" href={link} target="_blank" rel="noopener noreferrer"
    title={`${t("wa_chat")} · ${e164}`} aria-label={t("wa_chat")}
    onClick={(e) => openWhatsApp(e164, e)}><WaIcon /></a>;
}

/** A phone number with the WhatsApp icon beside it. Shows "—" when there is no number at all. */
export function PhoneWithWa({ phone, e164, status }: { phone: string | null | undefined; e164: string | null | undefined; status?: string | null }) {
  if (!phone && !e164) return <span className="muted">—</span>;
  return <span className="phone-wa"><bdi dir="ltr" className="mono">{e164 || phone}</bdi><WaPhoneIcon e164={e164} status={status} /></span>;
}
