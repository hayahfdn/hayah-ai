// The plaque of an order as it was last changed (Hayah, 19 Dec 2026): a change not saved yet on this device,
// else the newest saved version, else a fresh design from the order. The designer, the preview on the project
// page and the «إرسال التفاصيل» WhatsApp message all use this, so they always show the same plaque.
import { api, Project } from "../api";
import { defaultDesign, defaultSacrificeDesign, Design, normDesign } from "./render";
import { PlaqueRow } from "./flow";

export const draftKey = (kind: "well" | "sacrifice", no: number | string) => `hayah.plaque.${kind}.${no}`;

type Saved = { design: any; created_at: string };

/** The newest design among the local unsaved one and the saved versions; null when there is none. */
export function newest(kind: "well" | "sacrifice", no: number | string, flow: PlaqueRow | null, list: Saved[] = [], serverOnly = false):
  { design: Partial<Design>; at: string; local: boolean } | null {
  const v = (flow?.versions || []).find((x) => x.design && !x.design.auto && x.design.template);
  const server = v ? { design: v.design, at: v.created_at } : list[0]?.design?.template ? { design: list[0].design, at: list[0].created_at } : null;
  let local: { design: Design; at: string } | null = null;
  if (!serverOnly) try { local = JSON.parse(localStorage.getItem(draftKey(kind, no)) || "null"); } catch { /* ignore */ }
  if (local?.design?.template && (!server || new Date(local.at) > new Date(server.at))) return { ...local, local: true };
  return server ? { ...server, local: false } : null;
}

export async function latestWellDesign(p: Project): Promise<Design> {
  const [saved, flow] = await Promise.all([
    api<Saved[]>(`/api/projects/${p.well_id}/plaques`).catch(() => [] as Saved[]),
    api<PlaqueRow | null>(`/api/plaques/order/well/${p.well_id}`).catch(() => null)]);
  const n = newest("well", p.well_id, flow, saved);
  return normDesign({ ...defaultDesign(p as any), ...(n?.design || {}) }) as Design;
}

export async function latestSacrificeDesign(no: number | string): Promise<Design> {
  const [r, flow] = await Promise.all([
    api<{ sacrifice: any; saved: Saved[] }>(`/api/plaques/sacrifices/${no}`),
    api<PlaqueRow | null>(`/api/plaques/order/sacrifice/${no}`).catch(() => null)]);
  const n = newest("sacrifice", no, flow, r.saved);
  return normDesign({ ...defaultSacrificeDesign(r.sacrifice), ...(n?.design || {}) }) as Design;
}
