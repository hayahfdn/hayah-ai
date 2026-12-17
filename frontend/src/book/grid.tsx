// Shared Excel-style grid used by every sheet in the system.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AgGridReact } from "ag-grid-react";
import type { CellValueChangedEvent, ColDef, GridApi, RowClassParams } from "ag-grid-community";
import "ag-grid-community/styles/ag-grid.css";
import "ag-grid-community/styles/ag-theme-quartz.css";
import { fmtMoney, useI18n } from "../i18n";

export const n = (v: any) => (v === null || v === undefined || v === "" ? 0 : Number(v));
export const sum = <T,>(rows: T[], f: (r: T) => any) => rows.reduce((a, r) => a + n(f(r)), 0);
// Newest order first (order date, then the higher number); rows without a date go last (Hayah, 2026-11-19).
export const newestFirst = <T extends { order_date: string | null }>(no: (r: T) => number) => (a: T, b: T) =>
  (b.order_date || "").localeCompare(a.order_date || "") || no(b) - no(a);

/** Reload whenever any part of the app changes data (prompt edits, new rows…). */
export function useDataReload(reload: () => void) {
  const ref = useRef(reload);
  ref.current = reload;
  useEffect(() => {
    const h = () => ref.current();
    window.addEventListener("hayah:data-changed", h);
    return () => window.removeEventListener("hayah:data-changed", h);
  }, []);
}

/** «عرض مختصر / كل التفاصيل» (Hayah, 17 Dec 2026): the sheets open with only the everyday columns and no filter
 * row; one button shows everything. The choice is remembered on this device, per sheet. */
export function useFullView(sheet: string): [boolean, () => void] {
  const key = `hayah.fullView.${sheet}`;
  const [full, setFull] = useState(() => { try { return localStorage.getItem(key) === "1"; } catch { return false; } });
  const toggle = useCallback(() => setFull((v) => {
    try { localStorage.setItem(key, v ? "0" : "1"); } catch { /* storage blocked */ }
    return !v;
  }), [key]);
  return [full, toggle];
}

/** The button that switches between the short and the full view of a sheet. */
export function FullViewButton({ full, onToggle }: { full: boolean; onToggle: () => void }) {
  const { t } = useI18n();
  return <button type="button" className={full ? "on" : ""} aria-pressed={full} title={t(full ? "view_simple_help" : "view_full_help")} onClick={onToggle}>
    {full ? `▴ ${t("view_simple")}` : `▾ ${t("view_full")}`}</button>;
}

/** The shared "$1,250" money format (see fmtMoney); empty cells stay empty in the grids. */
export function useMoney() {
  return useMemo(() => (v: any) => (v === null || v === undefined || v === "" ? "" : fmtMoney(v)), []);
}

/** A money column that edits as a number and is sent to the API as a 2-decimal string. */
export function moneyCol<T>(field: string, header: string, editable: boolean, fmt: (v: any) => string, extra: Partial<ColDef<T>> = {}): ColDef<T> {
  return {
    field: field as any, headerName: header, editable: (p) => editable && !p.node.isRowPinned(), width: 115,
    cellDataType: "number", filter: "agNumberColumnFilter", cellClass: "num",
    valueGetter: (p: any) => (p.data?.[field] == null || p.data?.[field] === "" ? null : Number(p.data[field])),
    valueSetter: (p: any) => { p.data[field] = p.newValue == null ? null : String(p.newValue); return true; },
    valueFormatter: (p) => fmt(p.value), ...extra,
  };
}

export const dateCol = { cellDataType: "dateString" as const, filter: "agDateColumnFilter", width: 135 };

export function HayahGrid<T>({ rows, cols, totals, onEdit, rowClass, rowStyle, height, rowId, onCellDoubleClicked, gridRef, filters = true }: {
  rows: T[]; cols: ColDef<T>[]; totals?: Partial<T>[]; onEdit?: (e: CellValueChangedEvent<T>) => void;
  rowClass?: (p: RowClassParams<T>) => string | undefined; height?: string | number; rowId: (r: T) => string;
  rowStyle?: (p: RowClassParams<T>) => Record<string, string> | undefined;
  onCellDoubleClicked?: (e: any) => void; gridRef?: React.MutableRefObject<GridApi<T> | null>;
  filters?: boolean;  // the row of filter boxes under the headers (the header menu still filters)
}) {
  const { lang } = useI18n();
  return (
    <div className="ag-theme-quartz hayah-grid" style={{ height: height ?? "calc(100vh - 260px)", minHeight: 320 }}>
      <AgGridReact<T>
        rowData={rows}
        columnDefs={cols}
        defaultColDef={{ sortable: true, filter: true, resizable: true, floatingFilter: filters, minWidth: 80, width: 130 }}
        getRowId={(p) => rowId(p.data)}
        enableRtl={lang === "ar"}
        pinnedBottomRowData={totals as any}
        getRowClass={(p) => (p.node.isRowPinned() ? "total-row" : rowClass?.(p))}
        getRowStyle={(p) => (p.node.isRowPinned() ? undefined : rowStyle?.(p)) as any}
        rowHeight={40}
        singleClickEdit={false}
        stopEditingWhenCellsLoseFocus
        enterNavigatesVerticallyAfterEdit
        undoRedoCellEditing
        enableCellTextSelection
        suppressColumnVirtualisation
        onGridReady={(p) => { if (gridRef) gridRef.current = p.api; }}
        onCellValueChanged={(e) => { if (!e.node.isRowPinned() && e.oldValue !== e.newValue) onEdit?.(e); }}
        onCellDoubleClicked={onCellDoubleClicked}
        localeText={lang === "ar" ? AR_GRID : undefined}
      />
    </div>
  );
}

// Arabic labels for the grid's own menus and filters.
export const AR_GRID: Record<string, string> = {
  filterOoo: "تصفية…", equals: "يساوي", notEqual: "لا يساوي", contains: "يحتوي", notContains: "لا يحتوي",
  startsWith: "يبدأ بـ", endsWith: "ينتهي بـ", blank: "فارغ", notBlank: "غير فارغ", lessThan: "أقل من",
  greaterThan: "أكبر من", lessThanOrEqual: "أقل من أو يساوي", greaterThanOrEqual: "أكبر من أو يساوي",
  inRange: "بين", inRangeStart: "من", inRangeEnd: "إلى", andCondition: "و", orCondition: "أو",
  applyFilter: "تطبيق", resetFilter: "إعادة تعيين", clearFilter: "مسح", cancelFilter: "إلغاء",
  noRowsToShow: "لا توجد صفوف", loadingOoo: "جارٍ التحميل…", before: "قبل", after: "بعد",
  sortAscending: "ترتيب تصاعدي", sortDescending: "ترتيب تنازلي", sortUnSort: "إلغاء الترتيب",
  pinColumn: "تثبيت العمود", autosizeThisColumn: "ضبط عرض العمود", autosizeAllColumns: "ضبط كل الأعمدة",
  resetColumns: "إعادة الأعمدة", columns: "الأعمدة", filters: "عوامل التصفية",
};
