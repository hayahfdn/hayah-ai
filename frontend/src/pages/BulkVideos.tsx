// Upload many finished videos at once: each file goes to the well whose number is at the start of its name.
import { useRef, useState } from "react";
import { api } from "../api";
import { useAuth } from "../App";
import { useI18n } from "../i18n";
import { Modal } from "../ui";
import { uploadFinalVideo, type VideoData } from "./FinalVideos";

type State = "checking" | "ready" | "no_number" | "twice" | "no_order" | "has_video" | "failed" | "uploading" | "done";
interface Row { file: File; no: number | null; state: State; name?: string | null; progress?: number; note?: string }
const TONE: Record<State, string> = { checking: "", ready: "info", no_number: "bad", twice: "bad", no_order: "bad", has_video: "warn", failed: "bad", uploading: "warn", done: "ok" };

/** "1504_FINAL.mp4" → 1504. Only a number at the very start counts, so a date in the name is never taken for a well. */
export function wellNumber(filename: string): number | null {
  const m = /^(\d{3,5})(?=[ _.\-(])/.exec(filename.trim());
  return m ? Number(m[1]) : null;
}

export function BulkVideos({ onDone }: { onDone: () => void }) {
  const { t } = useI18n();
  const { refreshCounts } = useAuth();
  const input = useRef<HTMLInputElement>(null);
  const [rows, setRows] = useState<Row[] | null>(null);
  const [running, setRunning] = useState(false);
  const [room, setRoom] = useState<number | null>(null);
  const patch = (i: number, p: Partial<Row>) => setRows((rs) => rs && rs.map((r, k) => (k === i ? { ...r, ...p } : r)));

  const check = async (files: File[]) => {
    const list: Row[] = files.map((file) => ({ file, no: wellNumber(file.name), state: "checking" as State })).sort((a, b) => (a.no ?? 0) - (b.no ?? 0));
    for (const r of list) {
      if (!r.no) r.state = "no_number";
      else if (list.filter((x) => x.no === r.no).length > 1) r.state = "twice";
    }
    setRows(list); setRoom(null);
    try { setRoom((await api<{ room_bytes: number }>("/api/videos/space")).room_bytes); } catch { setRoom(0); }
    for (let i = 0; i < list.length; i++) {
      if (list[i].state !== "checking") continue;
      try {
        const d = await api<VideoData>(`/api/videos/order/well/${list[i].no}`);
        patch(i, { state: d.status === "not_uploaded" ? "ready" : "has_video", name: d.customer_name });
      } catch (e: any) { patch(i, { state: "no_order", note: e.message }); }
    }
  };

  const start = async () => {
    if (!rows) return;
    setRunning(true);
    // one at a time: the server is small
    for (let i = 0; i < rows.length; i++) {
      if (rows[i].state !== "ready" && rows[i].state !== "failed") continue;
      patch(i, { state: "uploading", progress: 0, note: undefined });
      try {
        // checked again just before sending, so a video somebody added meanwhile is never replaced
        const d = await api<VideoData>(`/api/videos/order/well/${rows[i].no}`);
        if (d.status !== "not_uploaded") { patch(i, { state: "has_video" }); continue; }
        await uploadFinalVideo("well", rows[i].no!, rows[i].file, (progress) => patch(i, { progress }));
        patch(i, { state: "done" });
      } catch (e: any) { patch(i, { state: "failed", note: e.message }); }
    }
    try { setRoom((await api<{ room_bytes: number }>("/api/videos/space")).room_bytes); } catch { /* shown value stays */ }
    setRunning(false); refreshCounts(); onDone();
  };

  const count = (s: State) => (rows || []).filter((r) => r.state === s).length;
  const todo = count("ready") + count("failed");
  const size = (rows || []).filter((r) => r.state === "ready" || r.state === "failed").reduce((n, r) => n + r.file.size, 0);
  const full = !running && room !== null && size > 0 && size > room;
  const gb = (n: number) => `${(n / 1024 ** 3).toFixed(1)} GB`;
  return <>
    <input ref={input} type="file" multiple accept="video/mp4,video/quicktime,.mp4,.mov" hidden
      onChange={(e) => { const f = Array.from(e.target.files || []); e.target.value = ""; if (f.length) check(f); }} />
    <button type="button" className="primary" onClick={() => input.current?.click()}>⬆ {t("vid_bulk")}</button>
    {rows && <Modal title={t("vid_bulk")} onClose={() => { if (!running) setRows(null); }}>
      <p className="muted">{t("vid_bulk_help")}</p>
      <div className="table-wrap"><table>
        <thead><tr><th>{t("pla_well")}</th><th>{t("customer_name")}</th><th>{t("vid_bulk_file")}</th><th>{t("vid_bulk_state")}</th></tr></thead>
        <tbody>{rows.map((r, i) => <tr key={i}>
          <td><b className="mono">{r.no ?? "—"}</b></td><td>{r.name || "—"}</td><td><bdi dir="ltr">{r.file.name}</bdi></td>
          <td><span className={`badge ${TONE[r.state]}`}>{t("vid_bulk_" + r.state)}{r.state === "uploading" ? ` ${r.progress ?? 0}%` : ""}</span>
            {r.state === "failed" && r.note ? <span className="muted"> {r.note}</span> : null}</td>
        </tr>)}</tbody>
      </table></div>
      {room !== null && <p className={full ? "error" : "muted"}>{t("vid_bulk_size")}: <bdi dir="ltr">{gb(size)}</bdi> · {t("vid_bulk_room")}: <bdi dir="ltr">{gb(room)}</bdi>{full ? ` · ${t("vid_bulk_full")}` : ""}</p>}
      <div className="toolbar">
        <button type="button" className="primary" disabled={running || !todo || room === null || full || count("checking") > 0} onClick={start}>⬆ {t("vid_bulk_start")} ({todo})</button>
        <button type="button" disabled={running} onClick={() => setRows(null)}>{t("vid_bulk_close")}</button>
        <span className="muted">{t("vid_bulk_done")}: {count("done")} / {rows.length}</span>
      </div>
    </Modal>}
  </>;
}
