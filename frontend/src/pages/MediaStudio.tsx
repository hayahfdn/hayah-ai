// Opens the media studio (footage, inspection, editing). It is a separate service on the same address:
// this page trades the login for a one-minute pass, the studio opens its own session with it.
import { useCallback, useEffect, useState } from "react";
import { api } from "../api";
import { useI18n } from "../i18n";
import { ErrorBox } from "../ui";

export default function MediaStudio() {
  const { t } = useI18n();
  const [error, setError] = useState<string | null>(null);
  const open = useCallback(async () => {
    setError(null);
    try {
      const { ticket } = await api<{ ticket: string }>("/api/media-studio/ticket", { method: "POST" });
      const r = await fetch("/studio/api/enter", { method: "POST", headers: { "Content-Type": "application/json", "X-Requested-With": "hayah" }, body: JSON.stringify({ ticket }) });
      if (!r.ok) throw new Error((await r.json().catch(() => null))?.error || t("studio_down"));
      window.location.replace("/studio/");
    } catch (e: any) { setError(e.message || t("studio_down")); }
  }, [t]);
  useEffect(() => { open(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="card">
      <h2>{t("nav_studio")}</h2>
      {error ? <><ErrorBox error={error} /><button className="btn" onClick={open}>{t("studio_retry")}</button></> : <p className="muted">{t("studio_opening")}</p>}
    </div>
  );
}
