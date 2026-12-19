// The plaque of an order on its project page (Hayah, 2026-11-19): drawn from what is recorded, the same drawing
// the designer uses. Since 19 Dec 2026 it is the plaque as it was last changed (latest.ts), not an older approved
// version. Read-only here; "Edit plaque" opens the designer.
import { useEffect, useState } from "react";
import { Project } from "../api";
import { useI18n } from "../i18n";
import { renderCanvas } from "./render";
import { latestWellDesign } from "./latest";

export default function PlaquePreview({ p, onReady }: { p: Project; onReady?: (dataUrl: string) => void }) {
  const { t } = useI18n();
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const c = await renderCanvas(await latestWellDesign(p), 540, 540);
        if (live) { const u = c.toDataURL("image/png"); setUrl(u); onReady?.(u); }
      } catch { if (live) setFailed(true); }
    })();
    return () => { live = false; };
  }, [p.well_id, p.version, p.plaque_media_id]);
  if (failed) return <p className="muted">{t("plaque_none_yet")}</p>;
  return url ? <img className="plaque-thumb" src={url} alt={`${t("plaque")} ${p.well_id}`} /> : <div className="plaque-thumb empty">…</div>;
}
