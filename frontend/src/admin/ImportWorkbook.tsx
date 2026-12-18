// Settings > Import workbook. One upload: it always replaces the old data with the sheet's data (Hayah, 17 Dec 2026).
// The old add-only import is gone; the past-imports list (with Remove) stays below.
import PastImports from "./PastImports";
import ReplaceWorkbook from "./ReplaceWorkbook";

export default function ImportWorkbook() {
  return (
    <div className="grid">
      <ReplaceWorkbook />
      <PastImports />
    </div>
  );
}
