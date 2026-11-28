// «تفاصيل طلب شوبيفاي» (Hayah, 28 Nov 2026): one page with everything HAYAH received from Shopify for an
// order: customer, every phone number cleaned for WhatsApp (wrong or doubled country code, extra 0), a big
// WhatsApp button that opens the chat straight in the app, all products with every option the customer
// filled in, the money, the checkout fields and where the order came from, and what was made from it.
// Selling prices only; no costs. Address, email and card details are never kept, so never shown.
import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { api } from "../api";
import { EDITORS, useAuth } from "../App";
import { useI18n } from "../i18n";
import { ErrorBox } from "../ui";
import { useShopifyLive } from "../shopifyLive";
import { openWhatsApp, waMe, WaPhoneIcon } from "../WaPhone";
import { WaIcon } from "../plaque/flow";
import * as I from "../icons";

type PhoneR = { where: "item" | "checkout" | "record"; status: string; original: string | null; e164: string | null; country: string | null; fixes: string[] };
type Item = { id: number; title: string; variant: string | null; quantity: number; price: number; discount: number; kind: string; props: Record<string, string> };
type Made = { line: number; unit: number; kind: string; title: string | null; amount: number | null; well: number | null; sacrifice: number | null; suqya: number | null };
type Detail = {
  id: number; name: string; created_at: string | null; financial_status: string | null; cancelled: boolean; total: number; currency: string;
  customer_name: string | null; country_code: string | null; source: string | null; status: string; message: string | null; note: string | null;
  items: Item[]; phones: PhoneR[]; made: Made[]; subtotal: number; discount: number; attrs: Record<string, string>;
  landing: string | null; referrer: string | null; shopify_id: number; updated_at: string | null; first_seen_at: string | null;
  received_by: string; store_domain: string | null;
};
const SHOWN_FIXES = ["double_cc", "wrong_cc", "extra_zero", "added_cc", "arabic_digits"];
const flag = (cc: string | null) => (cc && /^[A-Z]{2}$/i.test(cc) ? String.fromCodePoint(...[...cc.toUpperCase()].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65)) : "");
const pretty = (e164: string) => { // +966501234567 → +966 50 123 4567 (just for reading; links use the digits)
  const m = e164.match(/^\+(\d{1,3})(\d+)$/);
  if (!m) return e164;
  const cc = ["1", "7"].includes(e164[1]) ? e164.slice(1, 2) : /^\+(2[0-9]|3[0-9]|4[0-9]|5[1-8]|6[0-6]|8[1-6]|9[0-58])/.test(e164) ? e164.slice(1, 3) : e164.slice(1, 4);
  const rest = e164.slice(1 + cc.length);
  return `+${cc} ${rest.replace(/(\d{2,3})(\d{3})(\d{3,4})$/, "$1 $2 $3")}`;
};

export default function ShopifyOrderDetail() {
  const { id } = useParams();
  const { t, lang } = useI18n();
  const { can } = useAuth();
  const [d, setD] = useState<Detail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const load = () => api<Detail>(`/api/shopify/orders/${id}`).then((r) => { setD(r); setError(null); }).catch((e) => setError(e.message));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { load(); }, [id]);
  useShopifyLive("orders_version", () => load());
  if (!can(...EDITORS)) return <ErrorBox error="403" />;
  const region = (() => { try { return new Intl.DisplayNames([lang], { type: "region" }); } catch { return null; } })();
  const country = (cc: string | null) => (cc ? `${flag(cc)} ${region?.of(cc.toUpperCase()) || cc}` : "—");
  const when = (s: string | null) => (s ? new Date(s).toLocaleString(lang === "ar" ? "ar-EG-u-nu-latn" : "en-GB",
    { day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "—");
  const money = (n: number) => `${d?.currency === "USD" || !d ? "$" : d.currency + " "}${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const copy = (s: string) => { navigator.clipboard?.writeText(s).then(() => { setCopied(s); setTimeout(() => setCopied(null), 1500); }).catch(() => {}); };
  const back = <Link to="/shopify-orders" className="sd-back"><I.ChevronRight size={16} className="flip-ltr" aria-hidden="true" /> {t("sd_back")}</Link>;
  if (error) return <>{back}<ErrorBox error={error} /></>;
  if (!d) return <>{back}<p className="muted">{t("loading")}</p></>;

  const best = d.phones.find((p) => p.status === "valid" && p.e164);
  const pay = d.cancelled ? <span className="so-badge bad">{t("so_cancelled_b")}</span>
    : d.financial_status === "paid" || d.financial_status === "partially_refunded" ? <span className="so-badge ok">{t("so_paid")}</span>
    : d.financial_status === "refunded" || d.financial_status === "voided" ? <span className="so-badge bad">{t("so_refunded")}</span>
    : <span className="so-badge warn">{t("so_pending")}</span>;
  const handle = d.store_domain?.replace(/\.myshopify\.com$/, "");
  const chips = (line?: number) => d.made.filter((m) => line == null || m.line === line).map((m) =>
    m.well ? <Link key={`w${m.well}`} className="so-chip well" to={`/projects/${m.well}`}>{t("so_well")} {m.well}</Link>
      : m.sacrifice ? <Link key={`s${m.sacrifice}`} className="so-chip sac" to={`/plaque/sacrifice/${m.sacrifice}`}>{t("so_sac")} {m.sacrifice}</Link>
      : m.suqya ? <Link key={`q${m.suqya}`} className="so-chip suqya" to={`/plaque/suqya/${m.suqya}`}>💧 {t("so_suqya")} {m.suqya}</Link> : null);
  const extra = Math.round((d.total - (d.subtotal - d.discount)) * 100) / 100;
  const via = { webhook: t("sd_via_webhook"), sync: t("sd_via_sync"), history: t("sd_via_history") }[d.received_by] || d.received_by;
  const statusLabel = (() => { const k = "shop_st_" + d.status; const v = t(k); return v === k ? d.status : v; })();

  return <div className="sd">
    {back}
    <div className="topbar sd-top">
      <div>
        <span className="muted">{when(d.created_at)}</span>
        <h1><I.ShoppingBag size={24} aria-hidden="true" style={{ verticalAlign: "-4px" }} /> {t("sd_title")} <bdi className="mono">{d.name}</bdi></h1>
        <div className="sd-badges">{pay}<span className="so-badge">{statusLabel}</span></div>
      </div>
      {handle && <a className="btn sm" href={`https://admin.shopify.com/store/${handle}/orders/${d.shopify_id}`} target="_blank" rel="noopener noreferrer">
        <I.Share2 size={15} aria-hidden="true" /> {t("so_in_shopify")}</a>}
    </div>

    <div className="sd-grid">
      <section className="card sd-customer">
        <h2><I.UserRound size={18} aria-hidden="true" /> {t("sd_customer")}</h2>
        <dl className="sd-dl">
          <dt>{t("sd_name")}</dt><dd dir="auto"><b>{d.customer_name || "—"}</b></dd>
          <dt>{t("so_country")}</dt><dd>{country(d.country_code)}</dd>
        </dl>
        {best ? <a className="btn sd-wa" href={waMe(best.e164) || "#"} onClick={(e) => openWhatsApp(best.e164, e)} title={t("sd_wa_help")}>
          <WaIcon /> <span>{t("sd_wa_open")}</span> <bdi dir="ltr">{pretty(best.e164!)}</bdi></a>
          : <p className="sd-warn">{d.phones.length ? (d.phones[0].status === "needs_country" ? t("sd_need_country") : t("sd_bad_phone")) : t("sd_no_phone")}</p>}
        {d.phones.length > 0 && <>
          <h3>{t("sd_phones")}</h3>
          <ul className="sd-phones">{d.phones.map((p, i) => {
            const fixes = p.fixes.filter((f) => SHOWN_FIXES.includes(f));
            return <li key={i} className={p.status === "valid" ? "" : "bad"}>
              <div className="sd-phone-row">
                <bdi dir="ltr" className="mono sd-num">{p.e164 ? pretty(p.e164) : p.original}</bdi>
                <WaPhoneIcon e164={p.e164} status={p.status} />
                {p.e164 && <button type="button" className="sm ghost" onClick={() => copy(p.e164!)}>{copied === p.e164 ? t("sd_copied") : t("sd_copy")}</button>}
              </div>
              <div className="sd-phone-meta muted">
                {t(p.where === "item" ? "sd_from_item" : p.where === "record" ? "sd_from_record" : "sd_from_checkout")}
                {p.country && <> · {flag(p.country)}</>}
              </div>
              {fixes.length > 0 && <div className="sd-fixed"><I.Check size={14} aria-hidden="true" /> {t("sd_fixed")}: {fixes.map((f) => t("fix_" + f)).join("، ")}
                <span className="muted"> · {t("sd_typed")}: <bdi dir="ltr" className="mono">{p.original}</bdi></span></div>}
              {p.status === "needs_country" && <div className="sd-warn">{t("sd_need_country")}</div>}
              {p.status === "invalid" && <div className="sd-warn">{t("sd_bad_phone")}</div>}
            </li>;
          })}</ul>
        </>}
      </section>

      <section className="card sd-money">
        <h2><I.CircleDollarSign size={18} aria-hidden="true" /> {t("sd_money")}</h2>
        <dl className="sd-dl sd-sum">
          <dt>{t("sd_subtotal")}</dt><dd className="num">{money(d.subtotal)}</dd>
          {d.discount > 0 && <><dt>{t("sd_discount")}</dt><dd className="num">−{money(d.discount)}</dd></>}
          {Math.abs(extra) >= 0.01 && <><dt>{t("sd_extra")}</dt><dd className="num">{extra > 0 ? "" : "−"}{money(Math.abs(extra))}</dd></>}
          <dt className="sd-total">{t("sd_total_paid")}</dt><dd className="num sd-total">{money(d.total)}</dd>
          <dt>{t("so_payment")}</dt><dd>{pay}</dd>
        </dl>
      </section>
    </div>

    <section className="card">
      <h2><I.Package size={18} aria-hidden="true" /> {t("sd_items")} <span className="muted">({d.items.reduce((a, i) => a + (i.quantity || 1), 0)})</span></h2>
      <div className="sd-items">{d.items.map((i) => {
        const props = Object.entries(i.props);
        return <article key={i.id} className="sd-item">
          <div className="sd-item-head">
            <div><span className={`so-badge kind-${i.kind}`}>{t("sd_kind_" + i.kind)}</span> <b dir="auto">{i.title}</b>{i.variant && <span className="muted"> · {i.variant}</span>}</div>
            <div className="num sd-item-price">{money(i.price)} × {i.quantity}{i.discount ? <div className="muted">−{money(i.discount)}</div> : null}</div>
          </div>
          {props.length > 0 && <dl className="sd-dl sd-props">{props.map(([k, v]) => <div key={k} className="sd-prop"><dt dir="auto">{k}</dt><dd dir="auto">{v || "—"}</dd></div>)}</dl>}
          <div className="so-chips">{chips(i.id)}</div>
        </article>;
      })}</div>
    </section>

    <section className="card">
      <h2><I.ScrollText size={18} aria-hidden="true" /> {t("sd_info")}</h2>
      <dl className="sd-dl sd-info">
        {d.note && <><dt>{t("so_note")}</dt><dd dir="auto" className="sd-note">{d.note}</dd></>}
        <dt>{t("so_source")}</dt><dd>{d.source || "—"}</dd>
        {d.landing && <><dt>{t("sd_landing")}</dt><dd dir="ltr" className="sd-url">{d.landing}</dd></>}
        {d.referrer && <><dt>{t("sd_referrer")}</dt><dd dir="ltr" className="sd-url">{d.referrer}</dd></>}
        {Object.entries(d.attrs).map(([k, v]) => <div key={k} className="sd-contents"><dt dir="auto">{k}</dt><dd dir="auto">{v || "—"}</dd></div>)}
        <dt>{t("so_made")}</dt><dd>{d.made.some((m) => m.well || m.sacrifice || m.suqya) ? <div className="so-chips">{chips()}</div> : <span className="muted">{t("sd_made_none")}</span>}</dd>
        <dt>{t("sd_status")}</dt><dd>{statusLabel}{d.message && <div className="muted sd-msg">{d.message}</div>}</dd>
        <dt>{t("sd_received")}</dt><dd>{via}</dd>
        <dt>{t("sd_first_seen")}</dt><dd>{when(d.first_seen_at)}</dd>
        <dt>{t("sd_updated")}</dt><dd>{when(d.updated_at)}</dd>
        <dt>{t("sd_shopify_id")}</dt><dd className="mono">{d.shopify_id}</dd>
      </dl>
      <p className="muted sd-privacy">{t("sd_privacy")}</p>
    </section>
  </div>;
}
