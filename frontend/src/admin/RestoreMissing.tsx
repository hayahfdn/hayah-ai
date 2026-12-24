// Shown only when Shopify orders lost their well, sacrifice or سقيا to an upload: preview, then bring them back.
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
  duplicates: { kind: Kind; number: number; order: string }[];
  plaque_images_old_number: { kind: Kind; number: number }[];
}
const LABEL: Record<Kind, string> = { wells: "rp_well", sacrifices: "rp_sac", suqya: "rp_suqya" };

export default function RestoreMissing() {
  const { t } = useI18n();
  const [missing, setMissing] = useState(0);
  const [rep, setRep] = useState<Rep | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api<{ missing: number }>("/api/admin/import-workbook/missing").then((r) => setMissing(r.missing)).catch(() => {}); }, []);
  const run = async (apply: boolean) => {
    setBusy(true); setErr(null);
    const form = new FormData();
    form.append("apply", String(apply));
    try {
      setRep(await api<Rep>("/api/admin/import-workbook/restore", { form }));
      if (apply) { toast(t("rs_done")); dataChanged(); }
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  if (!missing) return null;
  return (
    <div className="card">
      <h2>{t("rs_title")} ({missing})</h2>
      <p className="muted">{t("rs_help")}</p>
      {!rep && <div className="actions"><button className="primary" disabled={busy} onClick={() => run(false)}>{busy ? t("imp_reading") : t("rp_preview")}</button></div>}
      <ErrorBox error={err} />
      {rep && <>
        <h3>{rep.applied ? `✓ ${t("rs_done")}` : t("rp_would")}</h3>
        <h4>{t("rs_back")}: {rep.restored.length}</h4>
        <div className="table-wrap"><table><tbody>{rep.restored.map((r) =>
          <tr key={`${r.kind}-${r.number}`}><td>{t(LABEL[r.kind])} <b className="mono">{r.number}</b></td><td className="mono" dir="ltr">{r.order}</td><td>{r.title || ""}</td><td>{r.name || ""}</td></tr>)}</tbody></table></div>
        {rep.moved.length > 0 && <>
          <h4>{t("rs_moved")}: {rep.moved.length}</h4>
          <ul>{rep.moved.map((m) => <li key={`${m.kind}-${m.from}`}>{t(LABEL[m.kind])} <span className="mono" dir="ltr">{m.from} → {m.to}{m.order ? ` (${m.order})` : ""}</span></li>)}</ul>
        </>}
        {rep.failed.length > 0 && <p>{t("rs_failed")}: {rep.failed.map((f) => `${t(LABEL[f.kind])} ${f.order}`).join("، ")}</p>}
        {rep.duplicates.length > 0 && <p>{t("rs_dup")}: {rep.duplicates.map((d) => `${t(LABEL[d.kind])} ${d.number} (${d.order})`).join("، ")}</p>}
        {rep.plaque_images_old_number.length > 0 && <p className="muted">{t("rp_num_images")}: {rep.plaque_images_old_number.map((p) => `${t(LABEL[p.kind])} ${p.number}`).join("، ")}</p>}
        {!rep.applied && <div className="actions">
          <button onClick={() => setRep(null)}>{t("cancel")}</button>
          <button className="primary" disabled={busy} onClick={() => run(true)}>{busy ? t("rp_working") : t("rs_apply")}</button>
        </div>}
      </>}
    </div>
  );
}
