// Upload the Excel workbook (super admin only). It updates the wells, sacrifices and money rows. No project is
// deleted, existing numbers change only when agreed, and سقيا follow Shopify (Hayah, 24 Dec 2026).
// Preview first (saves nothing), then one confirm button; a database backup is written before anything changes.
import { useEffect, useState } from "react";
import { api, dataChanged, download } from "../api";
import { useI18n } from "../i18n";
import { ErrorBox, toast } from "../ui";

interface Kept { number: number; why: string[] }
interface Move { from: number; to: number; why: string; name: string | null; order: string | null }
type NumKind = "wells" | "sacrifices" | "suqya";
interface Numbers { moves: Move[]; extra: { number: number; order: string }[]; sheet_top: number; next_number: number }
interface Rep {
  applied: boolean; file: string; backup: { files: string[]; notes: string[] } | null;
  previous_imports: { id: number; file: string; at: string }[];
  before: { wells: number; sacrifices: number; transactions: number };
  after: { wells: number; sacrifices: number; transactions: number };
  wells_updated: number; sacrifices_updated: number; wells_added: number; sacrifices_added: number; transactions_added: number;
  transactions_deleted: number;
  wells_kept: Kept[]; sacrifices_kept: Kept[]; transactions_kept: { id: number; date: string; amount: string; why: string }[];
  wise_relinked: number; hand_edits_overwritten: { number: number; fields: string[]; sacrifice?: boolean }[];
  deliveries_changed: { number: number; from: string | null; to: string }[];
  renumbered_check: { old: number; now: number; kind: string }[];
  import: { skipped_existing_wells: number[]; skipped_existing_sacrifices: number[] };
  problems: { where: string; problem: string; kind: string }[];
  numbers?: Record<NumKind, Numbers>;
  plaque_images_old_number?: Record<NumKind, number[]>;
  suqya?: { added: number[]; updated: number[]; skipped: (Kept & { order: string | null })[] };
  sheet_last_order?: number | null; wells_from_shopify?: Kept[]; sacrifices_from_shopify?: Kept[];
}
type Last = { file: string; at: string; by: string | null; after?: { wells: number; sacrifices: number; transactions: number } | null;
  sheet_last_order?: number | null; moves?: { kind: NumKind; from: number; to: number; order: string | null }[] } | null;
const KIND_LABEL: Record<NumKind, string> = { wells: "wells", sacrifices: "sacrifices", suqya: "rp_suqya" };

const short = (xs: (number | string)[], n = 40) => xs.slice(0, n).join(", ") + (xs.length > n ? ` … (+${xs.length - n})` : "");

export default function ReplaceWorkbook() {
  const { t } = useI18n();
  const [file, setFile] = useState<File | null>(null);
  const [link, setLink] = useState("");
  const [busy, setBusy] = useState(false);
  const [rep, setRep] = useState<Rep | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [show, setShow] = useState<string>("action");
  const [last, setLast] = useState<Last>(null);
  const [movesOk, setMovesOk] = useState(false);
  const loadLast = () => api<Last>("/api/admin/import-workbook/last").then(setLast).catch(() => {});
  useEffect(() => { loadLast(); }, []);

  const run = async (apply: boolean) => {
    if (!file && !link.trim()) return;
    setBusy(true); setErr(null);
    const form = new FormData();
    if (link.trim()) form.append("url", link.trim());
    else if (file) form.append("file", file);
    form.append("apply", String(apply));
    if (apply) { form.append("confirm", "REPLACE"); form.append("allow_moves", String(movesOk)); }
    try {
      const r = await api<Rep>("/api/admin/import-workbook/replace", { form });
      setRep(r);
      if (apply) { toast(t("rp_done")); dataChanged(); loadLast(); setTimeout(() => document.getElementById("rp-done")?.scrollIntoView({ behavior: "smooth" }), 50); }
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  };
  const reset = () => { setRep(null); setMovesOk(false); };
  const moves = rep?.numbers ? Object.values(rep.numbers).reduce((n, v) => n + v.moves.length, 0) : 0;
  const groups = { action: t("imp_action"), check: t("imp_check"), info: t("imp_info") } as Record<string, string>;
  const why = (w: string) => { const k = "rp_why_" + w.toLowerCase().replace(/[^a-z]+/g, "_").replace(/^_+|_+$/g, ""); const v = t(k); return v === k ? w : v; };

  return (
    <div className="card">
      <h2>{t("rp_title")}</h2>
      {last && <div className="rp-last">
        <b>{t("rp_last")}</b>: <span className="mono">{last.file}</span> · {new Date(last.at).toLocaleString()}{last.by ? ` · ${last.by}` : ""}
        {last.after && <> · {t("rp_last_now").replace("{w}", String(last.after.wells)).replace("{s}", String(last.after.sacrifices))}</>}
        {(last.moves?.length || 0) > 0 && <details><summary>{t("rp_last_moves")}: {last.moves!.length}</summary>
          <ul>{last.moves!.map((m) => <li key={`${m.kind}-${m.from}`}>{t(KIND_LABEL[m.kind])} <span className="mono" dir="ltr">{m.from} → {m.to}{m.order ? ` (${m.order})` : ""}</span></li>)}</ul></details>}
      </div>}
      <p className="muted">{t("rp_help")}</p>
      <ul className="muted" style={{ fontSize: 14 }}>
        <li>{t("rp_rule_update")}</li><li>{t("rp_rule_delete")}</li><li>{t("rp_rule_keep")}</li>
        <li>{t("rp_rule_money")}</li><li>{t("rp_rule_hand")}</li><li>{t("rp_rule_numbers")}</li><li>{t("rp_rule_backup")}</li>
      </ul>
      <input type="file" accept=".xlsx" onChange={(e) => { setFile(e.target.files?.[0] || null); setLink(""); reset(); }} />
      <p className="muted" style={{ margin: "10px 0 4px" }}>{t("imp_or_link")}</p>
      <input type="url" dir="ltr" style={{ width: "100%" }} placeholder="https://1drv.ms/… · https://docs.google.com/spreadsheets/…"
        value={link} onChange={(e) => { setLink(e.target.value); reset(); }} />
      <p className="muted" style={{ fontSize: 13 }}>{t("imp_link_help")}</p>
      <div className="actions">
        <button disabled={(!file && !link.trim()) || busy} onClick={() => run(false)}>{busy && !rep ? t("imp_reading") : t("rp_preview")}</button>
      </div>
      <ErrorBox error={err} />

      {rep && <>
        <h3>{rep.applied ? t("rp_applied") : t("rp_would")}</h3>
        {rep.previous_imports.length > 0
          ? <p className="muted">{t("rp_prev")}: {rep.previous_imports.map((p) => `${p.file} (${new Date(p.at).toLocaleDateString()})`).join(" · ")}</p>
          : <p className="muted">{t("rp_no_prev")}</p>}
        <div className="table-wrap"><table>
          <thead><tr><th></th><th>{t("wells")}</th><th>{t("sacrifices")}</th><th>{t("imp_money_rows")}</th></tr></thead>
          <tbody>
            <tr><td>{t("rp_now")}</td><td className="num">{rep.before.wells}</td><td className="num">{rep.before.sacrifices}</td><td className="num">{rep.before.transactions}</td></tr>
            <tr><td>{t("rp_updated")}</td><td className="num">{rep.wells_updated}</td><td className="num">{rep.sacrifices_updated}</td><td className="num">–</td></tr>
            <tr><td>{t("rp_deleted")}</td><td className="num">–</td><td className="num">–</td><td className="num">{rep.transactions_deleted}</td></tr>
            <tr><td>{t("rp_kept")}</td><td className="num">{rep.wells_kept.length}</td><td className="num">{rep.sacrifices_kept.length}</td><td className="num">{rep.transactions_kept.length}</td></tr>
            {((rep.wells_from_shopify?.length || 0) + (rep.sacrifices_from_shopify?.length || 0)) > 0 &&
              <tr><td>{t("rp_from_shopify").replace("{n}", String(rep.sheet_last_order ?? ""))}</td><td className="num">{rep.wells_from_shopify?.length || 0}</td><td className="num">{rep.sacrifices_from_shopify?.length || 0}</td><td className="num">–</td></tr>}
            <tr><td>{t("rp_added")}</td><td className="num">{rep.wells_added}</td><td className="num">{rep.sacrifices_added}</td><td className="num">{rep.transactions_added}</td></tr>
            <tr><td><b>{t("rp_after")}</b></td><td className="num"><b>{rep.after.wells}</b></td><td className="num"><b>{rep.after.sacrifices}</b></td><td className="num"><b>{rep.after.transactions}</b></td></tr>
          </tbody>
        </table></div>

        {rep.suqya && <p>{t("rp_suqya")}: {t("rp_suqya_line").replace("{a}", String(rep.suqya.added.length))
          .replace("{u}", String(rep.suqya.updated.length)).replace("{k}", String(rep.suqya.skipped.length))}</p>}
        {(rep.suqya?.skipped.length || 0) > 0 && <details><summary className="muted">{t("rp_suqya_skipped")}</summary>
          <ul>{rep.suqya!.skipped.map((k, i) => <li key={i}><span className="mono">{k.number}{k.order ? ` (${k.order})` : ""}</span>: {k.why.map(why).join("، ")}</li>)}</ul></details>}

        {rep.sheet_last_order && <p className="muted">{t("rp_cutoff").replace(/\{n\}/g, String(rep.sheet_last_order)).replace("{m}", String(rep.sheet_last_order + 1))}</p>}
        {((rep.wells_from_shopify?.length || 0) + (rep.sacrifices_from_shopify?.length || 0)) > 0 &&
          <p className="muted">{t("rp_from_shopify_list")}: <span className="mono">{short([...(rep.wells_from_shopify || []).map((k) => k.number),
            ...(rep.sacrifices_from_shopify || []).map((k) => `${t("rp_sac_one")} ${k.number}`)])}</span></p>}

        {rep.numbers && <div>
          <h4>{t("rp_num_title")}</h4>
          <p className="muted">{t("rp_num_help")}</p>
          {(Object.keys(rep.numbers) as NumKind[]).every((k) => rep.numbers![k].moves.length === 0) && <p className="muted">{t("rp_num_none")}</p>}
          {(Object.keys(rep.numbers) as NumKind[]).map((k) => {
            const n = rep.numbers![k];
            return <div key={k}>
              <p><b>{t(KIND_LABEL[k])}</b>: {n.moves.length} · {t("rp_num_next")}: <span className="mono">{n.next_number}</span></p>
              {n.moves.length > 0 && <details><summary className="muted">{short(n.moves.map((m) => `${m.from}→${m.to}`), 12)}</summary>
                <div className="table-wrap"><table><tbody>{n.moves.map((m) =>
                  <tr key={m.from}><td className="mono">{m.from} → {m.to}</td><td className="mono">{m.order || ""}</td><td>{m.name || ""}</td><td className="muted">{m.why}</td></tr>)}</tbody></table></div>
              </details>}
              {n.extra.length > 0 && <p className="muted">{t("rp_num_extra")}: <span className="mono">{n.extra.map((x) => `${x.number} (${x.order})`).join(", ")}</span></p>}
              {(rep.plaque_images_old_number?.[k] || []).length > 0 && <p className="muted">{t("rp_num_images")}: <span className="mono">{short(rep.plaque_images_old_number![k])}</span></p>}
            </div>;
          })}
        </div>}

        {(rep.wells_kept.length > 0 || rep.sacrifices_kept.length > 0) && <div>
          <h4>{t("rp_kept_title")}</h4>
          <p className="muted">{t("rp_kept_help")}</p>
          <ul>{[...rep.wells_kept.map((k) => ({ ...k, s: false })), ...rep.sacrifices_kept.map((k) => ({ ...k, s: true }))].slice(0, 60).map((k) =>
            <li key={`${k.s}-${k.number}`}><span className="mono">{k.s ? t("rp_sac") : t("rp_well")} {k.number}</span>: {k.why.map(why).join("، ")}</li>)}</ul>
        </div>}
        {rep.hand_edits_overwritten.length > 0 && <div>
          <h4>{t("rp_hand_title")}</h4>
          <p className="muted">{t("rp_hand_help")}</p>
          <ul>{rep.hand_edits_overwritten.slice(0, 60).map((h) =>
            <li key={`${h.sacrifice}-${h.number}`}><span className="mono">{h.sacrifice ? t("rp_sac") : t("rp_well")} {h.number}</span>: {h.fields.map((f) => t(f === "sale_price" ? "sale_amount" : f)).join("، ")}</li>)}</ul>
        </div>}
        {rep.renumbered_check.length > 0 && <div>
          <h4>{t("rp_renum_title")}</h4>
          <ul>{rep.renumbered_check.map((r) => <li key={`${r.kind}-${r.old}`}>{r.kind === "well" ? t("rp_well") : t("rp_sac")} {r.old} → {r.now}</li>)}</ul>
        </div>}
        {rep.deliveries_changed.length > 0 && <p className="muted">{t("rp_deliveries")}: {rep.deliveries_changed.length}</p>}
        {rep.transactions_kept.length > 0 && <p className="muted">{t("rp_tx_kept")}: {rep.transactions_kept.map((x) => `${x.date} ${x.amount}`).join(" · ")}</p>}
        {(rep.import.skipped_existing_wells.length > 0 || rep.import.skipped_existing_sacrifices.length > 0) &&
          <p className="muted">{t("imp_skipped")}: <span className="mono">{short([...rep.import.skipped_existing_wells, ...rep.import.skipped_existing_sacrifices])}</span></p>}
        {rep.problems.length > 0 && <details>
          <summary>{t("rp_problems")} ({rep.problems.filter((p) => p.kind === "action").length} {t("imp_action")})</summary>
          <div className="tabs">{Object.entries(groups).map(([k, label]) =>
            <button key={k} className={show === k ? "on" : ""} onClick={() => setShow(k)}>{label} ({rep.problems.filter((p) => p.kind === k).length})</button>)}</div>
          <div className="table-wrap"><table><tbody>
            {rep.problems.filter((p) => p.kind === show).map((p, i) => <tr key={i}><td className="mono" style={{ whiteSpace: "nowrap" }}>{p.where}</td><td>{p.problem}</td></tr>)}
          </tbody></table></div>
        </details>}

        {!rep.applied && <div style={{ marginTop: 12 }}>
          <p><b>{t("rp_type")}</b></p>
          {moves > 0 && <label style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 10 }}>
            <input type="checkbox" checked={movesOk} onChange={(e) => setMovesOk(e.target.checked)} />{t("rp_moves_ok")} ({moves})</label>}
          <div className="actions">
            <button onClick={reset}>{t("cancel")}</button>
            <button className="danger" disabled={busy || (moves > 0 && !movesOk)} onClick={() => run(true)}>{busy ? t("rp_working") : t("rp_apply")}</button>
          </div>
        </div>}
        {rep.applied && <div id="rp-done" className="rp-done">
          <h3>✓ {t("rp_done_title")}</h3>
          <p>{t("rp_done_body").replace("{w}", String(rep.after.wells)).replace("{s}", String(rep.after.sacrifices)).replace("{t}", String(rep.after.transactions))}</p>
        </div>}
        {rep.applied && rep.backup && <div>
          <p className="muted">{t("rp_backup")}:</p>
          <ul>{rep.backup.files.map((f) => <li key={f}><a href="#" className="mono" onClick={(e) => { e.preventDefault(); download(`/api/admin/backups/${encodeURIComponent(f)}`, f); }}>{f}</a></li>)}</ul>
        </div>}
      </>}
    </div>
  );
}
