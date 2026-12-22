// The plaque of an order as it was last changed (Hayah, 19-20 Dec 2026): the last change, kept on the server for
// every device (and on this device too in case the connection dropped), else the newest saved version, else a
// fresh design from the order. The designer, the preview on the project page and the «إرسال التفاصيل» WhatsApp
// message all use this, so they always show the same plaque.
import { api, Project } from "../api";
import { defaultDesign, defaultSacrificeDesign, Design, normDesign, syncCeramic } from "./render";
import { PlaqueRow } from "./flow";

export const draftKey = (kind: "well" | "sacrifice", no: number | string) => `hayah.plaque.${kind}.${no}`;

type Saved = { design: any; created_at: string; approved?: boolean };
export type Working = { design: any; at: string; by?: string | null } | null;

/** The last change kept on the server (null when the plaque was not changed after its last save). */
export const getWorking = (kind: "well" | "sacrifice", no: number | string) =>
  api<Working>(`/api/plaques/working/${kind}/${no}`).catch(() => null);

/** The newest design among the last change (server or this device) and the saved versions; null when there is none.
 *  local = true when it is a change newer than the latest saved version. */
export function newest(kind: "well" | "sacrifice", no: number | string, flow: PlaqueRow | null, list: Saved[] = [], serverOnly = false,
  working: Working = null): { design: Partial<Design>; at: string; local: boolean } | null {
  const v = (flow?.versions || []).find((x) => x.design && !x.design.auto && x.design.template);
  const server = v ? { design: v.design, at: v.created_at } : list[0]?.design?.template ? { design: list[0].design, at: list[0].created_at } : null;
  if (serverOnly) return server ? { ...server, local: false } : null;
  let best: { design: any; at: string } | null = null;
  try { best = JSON.parse(localStorage.getItem(draftKey(kind, no)) || "null"); } catch { /* ignore */ }
  if (!best?.design?.template) best = null;
  if (working?.design?.template && (!best || new Date(working.at) >= new Date(best.at))) best = { design: working.design, at: working.at };
  if (best && (!server || new Date(best.at) > new Date(server.at))) return { ...best, local: true };
  return server ? { ...server, local: false } : null;
}

/** A plaque the customer or a manager already approved is what gets printed: its picture is not changed any more. */
const APPROVED = new Set(["customer_approved", "approved_for_contractor", "sent_to_contractor"]);
export const followAddons = (d: Design, extras: string | null | undefined, flow: PlaqueRow | null, list: { approved?: boolean }[] = []): Design =>
  (flow && APPROVED.has(flow.status)) || list.some((s) => s.approved) ? d : syncCeramic(d, extras);

export async function latestWellDesign(p: Project): Promise<Design> {
  const [saved, flow, working] = await Promise.all([
    api<Saved[]>(`/api/projects/${p.well_id}/plaques`).catch(() => [] as Saved[]),
    api<PlaqueRow | null>(`/api/plaques/order/well/${p.well_id}`).catch(() => null), getWorking("well", p.well_id)]);
  const n = newest("well", p.well_id, flow, saved, false, working);
  return followAddons(normDesign({ ...defaultDesign(p as any), ...(n?.design || {}) }) as Design, p.extras, flow, saved);
}

export async function latestSacrificeDesign(no: number | string): Promise<Design> {
  const [r, flow, working] = await Promise.all([
    api<{ sacrifice: any; saved: Saved[] }>(`/api/plaques/sacrifices/${no}`),
    api<PlaqueRow | null>(`/api/plaques/order/sacrifice/${no}`).catch(() => null), getWorking("sacrifice", no)]);
  const n = newest("sacrifice", no, flow, r.saved, false, working);
  return normDesign({ ...defaultSacrificeDesign(r.sacrifice), ...(n?.design || {}) }) as Design;
}
