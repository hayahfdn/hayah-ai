// Settings > Import workbook: orders to restore (only when some are missing), the upload, and past imports.
// The old add-only import is gone; the past-imports list (with Remove) stays below.
import PastImports from "./PastImports";
import RestoreMissing from "./RestoreMissing";
import ReplaceWorkbook from "./ReplaceWorkbook";

export default function ImportWorkbook() {
  return (
    <div className="grid">
      <RestoreMissing />
      <ReplaceWorkbook />
      <PastImports />
    </div>
  );
}
