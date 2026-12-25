// Shown only when Shopify orders lost their well, sacrifice or سقيا to an upload, or سقيا stand out of place
// or twice: preview, then fix. A duplicate is deleted only when it is ticked.
import { useEffect, useState } from "react";
import { api, dataChanged } from "../api";
import { useI18n } from "../i18n";
import { ErrorBox, toast } from "../ui";

type Kind = "wells" | "sacrifices" | "suqya";
interface Rep {
  applied: boolean;
  restored: { kind: Kind; number: number; order: string; title: string | null; name: string | null }[];
  moved: { kind: Kind; from: number; to: number; order: string | null }[];
  failed: { kind: Kind; order: string; title: string | null }[];
  duplicates: { kind: Kind; id: number; number: number; order: string; same_as: number | null; locked: boolean }[];
  deleted: { kind: Kind; number: number; order: string }[];
  joined: { number: number; order: string; count: number; quantity: number; price: number; plaques_lost: number }[];
  plaque_images_old_number: { kind: Kind; number: number }[];
}
const LABEL: Record<Kind, string> = { wells: "rp_well", sacrifices: "rp_sac", suqya: "rp_suqya" };

/** suqyaOnly: on the سقيا page. Only سقيا are looked at and changed. */
export default function RestoreMissing({ suqyaOnly, onDone }: { suqyaOnly?: boolean; onDone?: () => void }) {
  const { t } = useI18n();
  const [missing, setMissing] = useState(0);
  const [suqya, setSuqya] = useState(0);
  const [del, setDel] = useState<number[]>([]);
  const [rep, setRep] = useState<Rep | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api<{ missing: number; suqya: number }>("/api/admin/import-workbook/missing").then((r) => { setMissing(suqyaOnly ? 0 : r.missing); setSuqya(r.suqya); }).catch(() => {}); }, []);
  const run = async (apply: boolean) => {
    setBusy(true); setErr(null);
    const form = new FormData();
    form.append("apply", String(apply));
    if (suqyaOnly) form.append("suqya_only", "true");
    if (apply) del.forEach((id) => form.append("delete_ids", String(id)));
    try {
      setRep(await api<Rep>("/api/admin/import-workbook/restore", { form }));
      if (apply) { toast(t(missing ? "rs_done" : "rs_sq_done")); dataChanged(); onDone?.(); }
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  if (!missing && !suqya) return null;
  return (
    <div className="card">
      <h2>{missing ? `${t("rs_title")} (${missing})` : `${t("rs_sq_title")} (${suqya})`}</h2>
      <p className="muted">{t(missing ? "rs_help" : "rs_sq_help")}</p>
      {!rep && <div className="actions"><button className="primary" disabled={busy} onClick={() => { setDel([]); run(false); }}>{busy ? t("imp_reading") : t("rp_preview")}</button></div>}
      <ErrorBox error={err} />
      {rep && <>
        <h3>{rep.applied ? `✓ ${t(missing ? "rs_done" : "rs_sq_done")}` : t("rp_would")}</h3>
        {rep.restored.length > 0 && <h4>{t("rs_back")}: {rep.restored.length}</h4>}
        <div className="table-wrap"><table><tbody>{rep.restored.map((r) =>
          <tr key={`${r.kind}-${r.number}`}><td>{t(LABEL[r.kind])} <b className="mono">{r.number}</b></td><td className="mono" dir="ltr">{r.order}</td><td>{r.title || ""}</td><td>{r.name || ""}</td></tr>)}</tbody></table></div>
        {rep.joined.length > 0 && <>
          <h4>{t("rs_joined")}</h4>
          <ul>{rep.joined.map((j) => <li key={j.number}>{t("rp_suqya")} <b className="mono">{j.number}</b> <span className="mono" dir="ltr">({j.order})</span>: {t("rs_joined_row").replace("{c}", String(j.count)).replace("{q}", String(j.quantity)).replace("{p}", String(j.price))}
            {j.plaques_lost > 0 && <b> {t("rs_joined_plaques").replace("{n}", String(j.plaques_lost))}</b>}</li>)}</ul>
        </>}
        {rep.moved.length > 0 && <>
          <h4>{t("rs_moved")}: {rep.moved.length}</h4>
          <ul>{rep.moved.map((m) => <li key={`${m.kind}-${m.from}`}>{t(LABEL[m.kind])} <span className="mono" dir="ltr">{m.from} → {m.to}{m.order ? ` (${m.order})` : ""}</span></li>)}</ul>
        </>}
        {rep.failed.length > 0 && <p>{t("rs_failed")}: {rep.failed.map((f) => `${t(LABEL[f.kind])} ${f.order}`).join("، ")}</p>}
        {rep.duplicates.length > 0 && <>
          <h4>{t("rs_dup")}: {rep.duplicates.length}</h4>
          <ul>{rep.duplicates.map((d) => <li key={d.id}>
            <label>{!rep.applied && !d.locked && <input type="checkbox" checked={del.includes(d.id)}
              onChange={(e) => setDel((x) => e.target.checked ? [...x, d.id] : x.filter((i) => i !== d.id))} />}{" "}
              {!rep.applied && !d.locked ? `${t("rs_dup_del")} ` : ""}{t(LABEL[d.kind])} <span className="mono" dir="ltr">{d.number} ({d.order})</span>
              {d.same_as ? <> {t("rs_dup_same")} <b className="mono">{d.same_as}</b></> : <> {t("rs_dup_two")}</>}</label></li>)}</ul>
        </>}
        {rep.deleted.length > 0 && <p>{t("rs_deleted")}: {rep.deleted.map((d) => `${t(LABEL[d.kind])} ${d.number} (${d.order})`).join("، ")}</p>}
        {rep.plaque_images_old_number.length > 0 && <p className="muted">{t("rp_num_images")}: {rep.plaque_images_old_number.map((p) => `${t(LABEL[p.kind])} ${p.number}`).join("، ")}</p>}
        {!rep.applied && <div className="actions">
          <button onClick={() => setRep(null)}>{t("cancel")}</button>
          <button className="primary" disabled={busy} onClick={() => run(true)}>{busy ? t("rp_working") : t(missing ? "rs_apply" : "rs_sq_apply")}</button>
        </div>}
      </>}
    </div>
  );
}
