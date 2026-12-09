// The Shopify order number (e.g. #1444) shown right beside a well's number (Hayah, 9 Dec 2026).
// Wells with no Shopify order show nothing. A tap opens that order's full page for the people who
// may see Shopify orders (managers and Employees); contractors only see the number.
import { MouseEvent, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "./api";
import { EDITORS, useAuth } from "./App";
import { useI18n } from "./i18n";
import { toast } from "./ui";

export const orderLabel = (v: string | null | undefined) => {
  const d = String(v ?? "").replace(/\D/g, "").replace(/^0+/, "");
  return d ? `#${d}` : null;
};

export default function ShopifyNo({ order, big }: { order: string | null | undefined; big?: boolean }) {
  const { t } = useI18n();
  const { can } = useAuth();
  const go = useNavigate();
  const [busy, setBusy] = useState(false);
  const label = orderLabel(order);
  if (!label) return null;
  const title = `${t("shop_order_no")} ${label}`;
  const stop = (e: MouseEvent) => e.stopPropagation();
  if (!can(...EDITORS)) return <span className={`shop-no${big ? " big" : ""}`} title={title}>{label}</span>;
  const open = async (e: MouseEvent) => {
    e.stopPropagation(); e.preventDefault();
    if (busy) return;
    setBusy(true);
    try {
      const r = await api<{ id: number }>(`/api/shopify/orders/by-number/${label.slice(1)}`);
      go(`/shopify-orders/${r.id}`);
    } catch { toast(`${label}: ${t("shop_order_missing")}`); }
    finally { setBusy(false); }
  };
  return (
    <button type="button" className={`shop-no link${big ? " big" : ""}`} title={title} aria-label={title}
      onClick={open} onDoubleClick={stop} onMouseDown={stop}>{label}</button>
  );
}
