// Project lookup in the business workbook, and the mirrored system spreadsheet.
import { config, productConfig } from './config.js';
import { get, all, run, insert, update, project, setProject, audit, openReview } from './db.js';
import { sheets, columnName, connected } from './google.js';
import { linked, findOrder, saveOrder, syncOrders, progress } from './hayah.js';
import { canonicalId, parseSheetDate, localTime, now, exclusive } from './util.js';

const norm = s => String(s ?? '').trim().replace(/\s+/g, ' ');
const col = (header, names) => { for (const n of names) { const i = header.indexOf(n); if (i >= 0) return i; } return -1; };

function readTab(tab, rows) {
  const c = config().sheets, header = (rows[0] ?? []).map(norm), h = c.headers;
  if (c.excludeTabs.map(norm).includes(norm(tab))) return null;
  const id = col(header, h.id), delivered = col(header, h.delivered);
  if (id < 0 || delivered < 0) return null;            // ledgers and finance tabs never match
  for (const [key, p] of Object.entries(config().products)) {
    const byTab = p.tabPattern ? new RegExp(p.tabPattern, 'i').test(norm(tab)) : norm(tab) === p.tab;
    const name = col(header, p.nameHeaders);
    if (name < 0 && !byTab) continue;
    return { product: key, tab, rows, c: { id, delivered, name: name >= 0 ? name : col(header, h.customer), received: col(header, h.received), ordered: col(header, h.ordered), contractor: col(header, h.contractor), phone: col(header, h.phone), country: col(header, h.country) } };
  }
  return null;
}
async function readSource() {
  const id = config().sheets.sourceId; if (!id) throw new Error('The project sheet is not configured');
  const out = [];
  for (const tab of await sheets.tabs(id)) {
    if (config().sheets.excludeTabs.map(norm).includes(norm(tab))) continue;
    if (!readTab(tab, await sheets.read(id, tab, '1:1'))) continue;
    out.push(readTab(tab, await sheets.read(id, tab)));
  }
  return out;
}
const country = contractor => { const k = norm(contractor).toLowerCase(); return Object.entries(config().sheets.contractorCountry).find(([p]) => k.startsWith(p))?.[1] ?? ''; };
function rowsOf(t) {
  return t.rows.slice(1).map((r, i) => ({ r, row: i + 2, id: canonicalId(r[t.c.id]) })).filter(x => x.id && (norm(x.r[t.c.name]) || norm(x.r[t.c.contractor])))
    .map(({ r, row, id }) => ({ product: t.product, tab: t.tab, row, id, columns: t.c, customer: norm(r[t.c.name]), contractor: norm(r[t.c.contractor]), phone: norm(r[t.c.phone]),
      country: norm(r[t.c.country]) || country(r[t.c.contractor]), ordered: parseSheetDate(r[t.c.ordered]), received: r[t.c.received], delivered: r[t.c.delivered] }));
}
/** Live search. Returns every matching row, so a repeated Project ID is noticed instead of guessed. */
export async function findInSheet(id, product = null) {
  if (linked()) return findOrder(id, product);
  return (await readSource()).filter(t => !product || t.product === product).flatMap(rowsOf).filter(x => x.id === canonicalId(id));
}
export function saveFromSheet(x) {
  if (linked()) return saveOrder(x);
  const old = project(x.product, x.id), base = { customer: x.customer, phone: x.phone, country: x.country, contractor: x.contractor, ordered_at: x.ordered };
  if (old) { if (Object.entries(base).some(([k, v]) => (old[k] ?? null) !== (v ?? null))) setProject(x.product, x.id, base); return; }
  const received = parseSheetDate(x.received), delivered = parseSheetDate(x.delivered);
  insert('projects', { product: x.product, project_id: x.id, ...base, received_at: received, delivered_at: delivered, legacy: Number(Boolean(received || delivered)),
    status: delivered ? 'delivered' : received ? 'manual' : 'new', delivery_status: delivered ? 'Delivered' : 'Pending', updated_at: now() }, true);
}
/** Brings the list of projects into the internal database for reports. */
export const importProjects = () => linked() ? syncOrders() : exclusive('import', async () => {
  const seen = new Map(), dup = [];
  for (const x of (await readSource()).flatMap(rowsOf)) { const k = x.product + '/' + x.id; seen.has(k) ? dup.push(x) : seen.set(k, x); }
  for (const x of seen.values()) saveFromSheet(x);
  for (const x of dup) openReview('duplicate_project', { product: x.product, projectId: x.id, message: `رقم المشروع مكرر في الجدول (${x.tab} صف ${x.row})` });
  return { projects: seen.size, duplicates: dup.length };
});
/** Writes one date into the business workbook. Filled cells and missing columns are left alone. */
export async function writeSourceDate(product, id, field, iso) {
  if (linked()) { if (field === 'received') await progress(product, id, `received:${iso}`, `وصلت مواد التصوير للمشروع ${id}`, { step: 'received' }); return 'HAYAH'; }
  const c = config(); if (!c.sheets.writeSource) return 'off';
  const found = await findInSheet(id, product); if (found.length !== 1) return 'not-unique';
  const x = found[0], i = x.columns[field]; if (i < 0) return 'no-column';
  if (norm(x[field])) return 'already-filled';
  const check = await sheets.read(c.sheets.sourceId, x.tab, `A${x.row}:AZ${x.row}`);   // the row may have moved
  if (canonicalId(check[0]?.[x.columns.id]) !== canonicalId(id)) throw new Error('The sheet changed while writing. It will be tried again');
  await sheets.write(c.sheets.sourceId, x.tab, `${columnName(i)}${x.row}`, [[localTime(iso, c.business.timezone)]], 'USER_ENTERED');
  return 'written';
}

// ---- System spreadsheet ----
export const PROJECT_FIELDS = [['Project ID', 'project_id'], ['Customer Name', 'customer'], ['Phone Number', 'phone'], ['Product Type', p => ({ wells: 'Well', water: 'Water Supply', sacrifices: 'Sacrifice' })[p.product]], ['Country', 'country'],
  ['Received Date', 'received_at', 1], ['Raw Media URL', 'raw_url'], ['GPS Latitude', 'lat'], ['GPS Longitude', 'lng'], ['Google Maps URL', 'maps_url'], ['Location Created', 'location_at', 1], ['Duplicate Location', p => p.lat == null ? '' : p.duplicate || 'No'],
  ['Inspection Status', 'inspection_status'], ['Missing Stages', p => stageNames(p)], ['Editing Status', 'editing_status'], ['Editing Completed', 'edited_at', 1], ['Quality Control', 'qc_status'], ['Final Video URL', 'final_url'], ['Ready Date', 'ready_at', 1],
  ['Delivery Date', 'delivered_at', 1], ['Delivery Status', 'delivery_status'], ['Project Status', p => STATUS_AR[p.status] ?? p.status], ['Employee', 'employee'], ['Message Reference', 'message_ref'], ['Delivery Reference', 'delivery_ref'], ['Last Updated', 'updated_at', 1], ['Notes', 'notes']];
export const STATUS_AR = { new: 'بانتظار المواد', received: 'تم الاستلام', inspecting: 'قيد الفحص', incomplete: 'مواد ناقصة', review: 'بانتظار المراجعة', rejected: 'مرفوض', approved: 'بانتظار المونتاج', editing: 'قيد المونتاج', final_review: 'بانتظار اعتماد الفيديو', blocked: 'بانتظار بيانات التسليم', ready: 'جاهز للتسليم', delivering: 'بانتظار اعتماد التسليم', delivered: 'تم التسليم', manual: 'خارج النظام' };
export const stageNames = p => JSON.parse(p.missing || '[]').map(id => productConfig(p.product).stages.find(s => s.id === id)?.ar ?? id).join('، ');
const LOG = ['Event ID', 'Project ID', 'Product', 'Workflow', 'Action', 'Timestamp', 'Result', 'Error Details', 'Employee or System'];
const tabsNeeded = () => [...Object.values(config().products).map(p => p.tab), 'Activity Log', 'Errors', 'System Configuration'];
// Text that starts like a formula is stored as text, because values are written RAW.
export const systemSheetId = () => config().sheets.systemId;

export async function setupSystemSheet() {
  const id = systemSheetId(); if (!id) return null;
  const have = await sheets.tabs(id), missing = tabsNeeded().filter(t => !have.includes(t));
  if (missing.length) await sheets.addTabs(id, missing);
  for (const p of Object.values(config().products)) await header(id, p.tab, PROJECT_FIELDS.map(f => f[0]));
  for (const t of ['Activity Log', 'Errors']) await header(id, t, LOG);
  await header(id, 'System Configuration', ['Setting', 'Value']);
  return missing;
}
async function header(id, tab, names) {
  const cur = (await sheets.read(id, tab, '1:1'))[0] ?? [];
  if (!cur.length) return sheets.write(id, tab, 'A1', [names]);
  if (names.some((n, i) => norm(cur[i]) !== n)) throw new Error(`Columns in the "${tab}" tab were changed. Restore the header row before syncing`);
}
const flat = (o, p = '') => Object.entries(o).flatMap(([k, v]) => v && typeof v === 'object' && !Array.isArray(v) ? flat(v, p + k + '.') : [[p + k, typeof v === 'object' ? JSON.stringify(v) : v]]);

export const syncSystemSheet = () => exclusive('sync', async () => {
  const id = systemSheetId(); if (!id || !connected()) return { skipped: true };
  const tz = config().business.timezone; let rows = 0;
  await setupSystemSheet();
  for (const [key, pc] of Object.entries(config().products)) {
    const changed = all('SELECT * FROM projects WHERE product=? AND (synced_at IS NULL OR synced_at < updated_at) ORDER BY CAST(project_id AS INTEGER) LIMIT 2000', key);
    if (!changed.length) continue;
    const ids = (await sheets.read(id, pc.tab, 'A:A')).map(r => canonicalId(r[0]));
    const cells = p => PROJECT_FIELDS.map(([, f, date]) => { const v = typeof f === 'function' ? f(p) : p[f]; return date ? localTime(v, tz) : v ?? ''; });
    const fresh = [], old = [];
    for (const p of changed) { const i = ids.indexOf(p.project_id); (i > 0 ? old : fresh).push([p, i + 1]); }
    for (const [p, row] of old) {
      const notes = (await sheets.read(id, pc.tab, `A${row}:AZ${row}`))[0] ?? [], c = cells(p), n = PROJECT_FIELDS.length - 1;
      if (norm(notes[n]) && norm(notes[n]) !== norm(p.notes)) { c[n] = notes[n]; run('UPDATE projects SET notes=? WHERE product=? AND project_id=?', notes[n], p.product, p.project_id); }   // manual comments win
      await sheets.write(id, pc.tab, `A${row}`, [c]);
    }
    if (fresh.length) await sheets.write(id, pc.tab, `A${Math.max(ids.length, 1) + 1}`, fresh.map(([p]) => cells(p)));   // fixed position, so a repeated call cannot duplicate rows
    for (const p of changed) run('UPDATE projects SET synced_at=? WHERE product=? AND project_id=?', p.updated_at, p.product, p.project_id);
    rows += changed.length;
  }
  for (;;) {
    const log = all('SELECT * FROM audit WHERE synced=0 ORDER BY seq LIMIT 500'); if (!log.length) break;
    const line = a => [a.event_id, a.project_id ?? '', a.product ?? '', a.workflow, a.action, localTime(a.at, tz), a.result, a.error ?? '', a.actor];
    for (const [tab, list] of [['Activity Log', log], ['Errors', log.filter(a => a.result === 'error')]]) {
      if (!list.length) continue;
      const have = (await sheets.read(id, tab, 'A:A')).map(r => r[0]), known = new Set(have.slice(-1500)), add = list.filter(a => !known.has(a.event_id));
      if (add.length) await sheets.write(id, tab, `A${Math.max(have.length, 1) + 1}`, add.map(line));
    }
    run(`UPDATE audit SET synced=1 WHERE seq<=? AND synced=0`, log.at(-1).seq);
    rows += log.length;
  }
  const settings = flat(config());
  await sheets.write(id, 'System Configuration', 'A2', [...settings, ...Array(20).fill(['', ''])]);
  return { rows };
});
