// The small arrow beside every project number (Hayah, 2026-11-19). Since 19 Dec 2026 it opens the plaque
// editor straight away (well, sacrifice or سقيا). It is separate from clicking the number and from the row's
// other buttons (it stops the click from reaching them). The WhatsApp «send details» icon sits beside it.
import { Link } from "react-router-dom";
import { useI18n } from "./i18n";
import SendDetails from "./SendDetails";
import { EDITORS, useAuth } from "./App";

export const openPath = (kind: "well" | "sacrifice" | "suqya", no: number | string) =>
  kind === "well" ? `/plaque/${no}` : kind === "suqya" ? `/plaque/suqya/${no}` : `/plaque/sacrifice/${no}`;

export default function OpenIcon({ kind = "well", no, send = true }: { kind?: "well" | "sacrifice" | "suqya"; no: number | string; send?: boolean }) {
  const { t } = useI18n();
  const { can } = useAuth();
  const editor = can(...EDITORS);  // people who cannot edit plaques (contractors) still get the project page
  const label = `${editor ? t("plaque_edit") : t("open_project")} ${no}`;
  return (<>
    <Link className="open-ico" to={editor ? openPath(kind, no) : kind === "well" ? `/projects/${no}` : openPath(kind, no)} title={label} aria-label={label}
      onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}>
      <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false">
        <path d="M6 3H3.5A1.5 1.5 0 0 0 2 4.5v8A1.5 1.5 0 0 0 3.5 14h8a1.5 1.5 0 0 0 1.5-1.5V10" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
        <path d="M9 2h5v5M14 2 7.5 8.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </Link>
    {send && <SendDetails kind={kind} no={no} />}
  </>);
}
