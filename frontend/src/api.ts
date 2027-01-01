// Thin API client. The token lives only in memory. What keeps a device signed in is an HttpOnly cookie
// that scripts cannot read: resumeSession() trades it for a token. No API keys or secrets reach the browser.
let token: string | null = null;
export const getToken = () => token;
export const setToken = (t: string | null) => { token = t; };

// Set by "Sign out". It signs out the other open tabs too, and keeps this device signed out
// even if the server could not be reached to delete the cookie.
export const SIGNED_OUT_KEY = "hayah.signedout";
const signedOut = () => { try { return localStorage.getItem(SIGNED_OUT_KEY) !== null; } catch { return false; } };

export function startSession(r: { access_token: string }) {
  token = r.access_token;
  try { localStorage.removeItem(SIGNED_OUT_KEY); } catch { /* storage blocked */ }
}
export function endSession() {
  token = null;
  try { localStorage.setItem(SIGNED_OUT_KEY, "1"); } catch { /* storage blocked */ }
  fetch("/api/auth/logout", { method: "POST" }).catch(() => {});
}

/** "in": signed in. "out": the server says a sign-in is needed. "offline": no answer (e.g. during an update), try again. */
export type Resume = "in" | "out" | "offline";
let resuming: Promise<Resume> | null = null;
export function resumeSession(): Promise<Resume> {
  return (resuming ??= resume().finally(() => { resuming = null; }));
}
async function resume(): Promise<Resume> {
  if (signedOut()) { fetch("/api/auth/logout", { method: "POST" }).catch(() => {}); return "out"; }
  try {
    const res = await fetch("/api/auth/session", { method: "POST" });
    if (res.status === 401) return "out";
    if (!res.ok) return "offline";
    const r = await res.json() as { access_token: string; user: User };
    if (signedOut()) return "out";
    token = r.access_token;
    window.dispatchEvent(new CustomEvent("hayah:user", { detail: r.user }));
    return "in";
  } catch { return "offline"; }
}

export class ApiError extends Error { constructor(public status: number, message: string) { super(message); } }

export async function api<T = any>(path: string, opts: { method?: string; body?: any; form?: FormData; query?: Record<string, any> } = {}): Promise<T> {
  const url = new URL(path, window.location.origin);
  Object.entries(opts.query || {}).forEach(([k, v]) => { if (v !== undefined && v !== null && v !== "") url.searchParams.set(k, String(v)); });
  const headers: Record<string, string> = {};
  let body: BodyInit | undefined;
  if (opts.form) body = opts.form;
  else if (opts.body !== undefined) { headers["Content-Type"] = "application/json"; body = JSON.stringify(opts.body); }
  const send = () => {
    if (token) headers.Authorization = `Bearer ${token}`;
    return fetch(url.toString().replace(window.location.origin, ""), { method: opts.method || (body ? "POST" : "GET"), headers, body });
  };
  let res = await send();
  if (res.status === 401 && path !== "/api/auth/login") {
    const state = await resumeSession();
    if (state === "in") res = await send();
    else if (state === "out") { token = null; window.dispatchEvent(new Event("hayah:logout")); }
  }
  if (!res.ok) {
    let msg = res.statusText;
    try { const j = await res.json(); msg = typeof j.detail === "string" ? j.detail : (j.detail || []).map((d: any) => `${(d.loc || []).slice(-1)[0]}: ${d.msg}`).join("; "); } catch { /* ignore */ }
    throw new ApiError(res.status, msg);
  }
  if (res.status === 204) return undefined as T;
  const ct = res.headers.get("content-type") || "";
  return (ct.includes("json") ? res.json() : res.text()) as Promise<T>;
}

export async function download(path: string, filename: string) {
  const res = await fetch(path, { headers: { Authorization: `Bearer ${getToken()}` } });
  if (!res.ok) throw new Error(res.statusText || String(res.status));
  const blob = await res.blob();
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob); a.download = filename; a.click();
  URL.revokeObjectURL(a.href);
}

export type Role = "super_admin" | "operations_manager" | "staff" | "contractor" | "maintenance" | "viewer";
export interface User { id: number; email: string; full_name: string; role: Role; is_active: boolean; preferred_lang: "ar" | "en"; phone: string | null; contractor_id: number | null; last_login_at: string | null; ui_zoom?: number | null; }
export interface Contractor { id: number; code: string; name: string; country: string | null; phone: string | null; is_active: boolean; notes: string | null; color?: string | null; kind?: "wells" | "sacrifices" | "both"; }
export interface Project {
  id: number; well_id: number; order_date: string | null; customer_name: string | null; customer_phone: string | null;
  customer_phone_e164?: string | null; customer_phone_country?: string | null; customer_phone_status?: string | null;
  country: string | null; city: string | null; village: string | null; well_type: string | null; sales_source: string | null; source_group?: string | null;
  contractor_id: number | null; contractor: Contractor | null; sale_amount: string | null; cost: string | null; currency: string;
  payment_method: string | null; extras: string | null; shopify_order: string | null; dedication?: string | null; received_date: string | null;
  listed_at?: string | null; addon_sacrifices?: { sacrifice_no: number; animal_type: string | null; sale_price: string | null; currency: string }[];
  payment_status: string; construction_status: string; construction_start_date: string | null; completion_date: string | null;
  delivery_status: string; delivery_date: string | null; delivery_estimated?: boolean; raw_media_folder_url: string | null; final_video_link: string | null;
  video_status: string; maintenance_status: string; last_maintenance_date: string | null; next_maintenance_date: string | null;
  notes: string | null; merged_into_id: number | null; is_sample: boolean; version: number; updated_at: string; created_at: string;
  plaque_status?: "draft" | "approved" | null; waiting_contractor?: boolean; plaque_media_id?: number | null; plaque_approved_at?: string | null; plaque_approved_by?: string | null;
}
export interface NavContractor { id: number; code: string; name: string; country: string; color: string | null; kind?: string; }
export interface NavData {
  current: string; wells: string[]; sacrifices: string[]; contractors: NavContractor[];
  partners: { code: string; name: string }[]; banks: { code: string; name: string }[];
}

/** An authenticated file (e.g. an approved plaque) as an object URL for <img src>. */
export async function fileUrl(path: string): Promise<string> {
  const res = await fetch(path, { headers: { Authorization: `Bearer ${getToken()}` } });
  if (!res.ok) throw new ApiError(res.status, res.statusText);
  return URL.createObjectURL(await res.blob());
}
export interface Sacrifice {
  id: number; sacrifice_no: number; order_date: string | null; donor_name: string | null; received_date: string | null;
  customer_phone?: string | null; customer_phone_e164?: string | null; customer_phone_country?: string | null; customer_phone_status?: string | null;
  delivery_date: string | null; delivery_status?: string; delivery_estimated?: boolean; contractor_id: number | null; animal_type: string | null; cost: string | null; sale_price: string | null;
  currency: string; payment_method: string | null; extras: string | null; sales_source: string | null; source_group?: string | null; shopify_order: string | null;
  parent_project_id?: number | null; parent_well_id?: number | null;
  intention: string | null; dedication?: string | null; notes: string | null; is_sample: boolean; version: number; updated_at: string; cancelled?: boolean;
}
export interface Account { id: number; code: string; name: string; kind: "bank" | "partner"; currency: string; notes: string | null; is_active: boolean; }
export interface Tx {
  id: number; date: string; kind: string; direction: "in" | "out"; account_id: number | null; contractor_id: number | null;
  channel: string | null; category: string | null; amount: string; currency: string; description: string | null; reference: string | null;
  voided: boolean; void_reason: string | null; is_sample: boolean; version: number; updated_at: string; balance?: number;
}
export const TX_KINDS = ["income", "contractor_payment", "ad_spend", "operating_expense", "partner_took", "partner_spent", "partner_withdrawal", "loan", "transfer", "other"];
/** Tell every open sheet to reload (after a prompt edit, a new row, etc.). */
export const dataChanged = () => window.dispatchEvent(new Event("hayah:data-changed"));

/** Wells pages offer wells (and both) contractors; the sacrifices page offers sacrifices (and both) contractors. */
export const forWells = <T extends { kind?: string | null }>(c: T) => c.kind !== "sacrifices";
export const forSacrifices = <T extends { kind?: string | null }>(c: T) => c.kind !== "wells";
