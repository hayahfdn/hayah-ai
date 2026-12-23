import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { now, uid } from './util.js';

export const DATA = path.resolve(process.env.DATA_DIR || './data');
fs.mkdirSync(DATA, { recursive: true });
export const sql = new DatabaseSync(path.join(DATA, 'hayah.db'));
sql.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT, updated_by TEXT);
CREATE TABLE IF NOT EXISTS secrets(key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT, updated_by TEXT);
CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY, username TEXT UNIQUE NOT NULL, name TEXT, role TEXT NOT NULL, pass TEXT NOT NULL, active INTEGER DEFAULT 1, created_at TEXT);
CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), expires_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS employees(phone TEXT PRIMARY KEY, name TEXT NOT NULL, products TEXT NOT NULL DEFAULT '[]', role TEXT NOT NULL DEFAULT 'employee', active INTEGER DEFAULT 1, last_inbound TEXT);
CREATE TABLE IF NOT EXISTS events(id TEXT PRIMARY KEY, provider TEXT, channel TEXT, sender TEXT, sender_name TEXT, sent_at TEXT, type TEXT, body TEXT, status TEXT DEFAULT 'new', attempts INTEGER DEFAULT 0, error TEXT, created_at TEXT);
CREATE TABLE IF NOT EXISTS submissions(id TEXT PRIMARY KEY, product TEXT, project_id TEXT, sender TEXT, sender_name TEXT, channel TEXT, source TEXT, message_ref TEXT, status TEXT DEFAULT 'open', lat REAL, lng REAL, first_at TEXT, last_at TEXT, activity_at TEXT, note TEXT);
CREATE TABLE IF NOT EXISTS projects(product TEXT, project_id TEXT, status TEXT DEFAULT 'new', customer TEXT, phone TEXT, country TEXT, contractor TEXT, employee TEXT,
  ordered_at TEXT, received_at TEXT, message_ref TEXT, lat REAL, lng REAL, maps_url TEXT, location_at TEXT, duplicate TEXT DEFAULT '', duplicate_of TEXT, duplicate_m REAL, location_ok INTEGER DEFAULT 0,
  inspection_status TEXT, missing TEXT, report TEXT, approved_at TEXT, approved_by TEXT, archived_at TEXT, raw_url TEXT, final_url TEXT, final_file TEXT, whatsapp_file TEXT, plan TEXT, template_version INTEGER,
  editing_status TEXT, edit_started_at TEXT, edited_at TEXT, qc_status TEXT, qc TEXT, ready_at TEXT, delivered_at TEXT, delivery_ref TEXT, delivery_status TEXT DEFAULT 'Pending', notes TEXT, legacy INTEGER DEFAULT 0,
  updated_at TEXT, synced_at TEXT, PRIMARY KEY(product, project_id));
CREATE TABLE IF NOT EXISTS files(id TEXT PRIMARY KEY, submission_id TEXT, product TEXT, project_id TEXT, kind TEXT, name TEXT, mime TEXT, path TEXT, sha256 TEXT, size INTEGER, source_ref TEXT, status TEXT DEFAULT 'stored', probe TEXT, drive_id TEXT, drive_url TEXT, created_at TEXT);
CREATE INDEX IF NOT EXISTS files_sha ON files(sha256); CREATE INDEX IF NOT EXISTS files_project ON files(product, project_id);
CREATE UNIQUE INDEX IF NOT EXISTS files_source ON files(source_ref) WHERE source_ref IS NOT NULL;
CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY, step TEXT, product TEXT, project_id TEXT, payload TEXT, status TEXT DEFAULT 'pending', attempts INTEGER DEFAULT 0, run_after TEXT, lease_until TEXT, error TEXT, created_at TEXT, finished_at TEXT);
CREATE UNIQUE INDEX IF NOT EXISTS jobs_active ON jobs(step, product, project_id, coalesce(json_extract(payload,'$.key'),'')) WHERE status IN ('pending','running');
CREATE TABLE IF NOT EXISTS reviews(id TEXT PRIMARY KEY, kind TEXT, product TEXT, project_id TEXT, detail TEXT, status TEXT DEFAULT 'open', resolution TEXT, resolved_by TEXT, created_at TEXT, resolved_at TEXT);
CREATE TABLE IF NOT EXISTS outbox(id TEXT PRIMARY KEY, dedupe TEXT UNIQUE, recipient TEXT, kind TEXT, body TEXT, status TEXT DEFAULT 'pending', attempts INTEGER DEFAULT 0, run_after TEXT, provider_ref TEXT, error TEXT, created_at TEXT, sent_at TEXT);
CREATE TABLE IF NOT EXISTS audit(seq INTEGER PRIMARY KEY AUTOINCREMENT, event_id TEXT, at TEXT, product TEXT, project_id TEXT, workflow TEXT, action TEXT, result TEXT, error TEXT, actor TEXT, synced INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS folders(path TEXT PRIMARY KEY, drive_id TEXT NOT NULL, url TEXT);
CREATE TABLE IF NOT EXISTS assets(slot TEXT PRIMARY KEY, name TEXT, path TEXT, sha256 TEXT, updated_at TEXT, updated_by TEXT);
`);
// Columns added after the first release.
for (const [t, c, d] of [['projects', 'hayah_id', 'INTEGER'], ['projects', 'folder', 'TEXT'], ['sessions', 'tv', 'INTEGER'], ['sessions', 'checked_at', 'TEXT']])
  if (!sql.prepare(`PRAGMA table_info(${t})`).all().some(x => x.name === c)) sql.exec(`ALTER TABLE ${t} ADD COLUMN ${c} ${d}`);
sql.exec('CREATE UNIQUE INDEX IF NOT EXISTS projects_hayah ON projects(product, hayah_id) WHERE hayah_id IS NOT NULL');

const cache = new Map();
const prep = q => { let s = cache.get(q); if (!s) cache.set(q, s = sql.prepare(q)); return s; };
const val = v => v === undefined ? null : typeof v === 'boolean' ? Number(v) : v !== null && typeof v === 'object' ? JSON.stringify(v) : v;
export const get = (q, ...a) => prep(q).get(...a.map(val));
export const all = (q, ...a) => prep(q).all(...a.map(val));
export const run = (q, ...a) => prep(q).run(...a.map(val));
export function tx(fn) { sql.exec('BEGIN IMMEDIATE'); try { const r = fn(); sql.exec('COMMIT'); return r; } catch (e) { sql.exec('ROLLBACK'); throw e; } }
export function insert(table, row, orIgnore = false) {
  const k = Object.keys(row);
  return run(`INSERT ${orIgnore ? 'OR IGNORE ' : ''}INTO ${table}(${k.join(',')}) VALUES(${k.map(() => '?').join(',')})`, ...Object.values(row)).changes;
}
export function update(table, set, where) {
  const k = Object.keys(set), w = Object.keys(where);
  return run(`UPDATE ${table} SET ${k.map(x => x + '=?').join(',')} WHERE ${w.map(x => x + '=?').join(' AND ')}`, ...Object.values(set), ...Object.values(where)).changes;
}

export const project = (product, id) => get('SELECT * FROM projects WHERE product=? AND project_id=?', product, id);
export const setProject = (product, project_id, set) => update('projects', { ...set, updated_at: now() }, { product, project_id });

export function audit({ product = null, projectId = null, workflow, action, result = 'ok', error = null, actor = 'system', eventId = uid('ev_') }) {
  insert('audit', { event_id: eventId, at: now(), product, project_id: projectId, workflow, action, result, error: error && String(error).slice(0, 1000), actor });
}

/** One open review per kind, project and key, so repeated failures do not flood the queue. */
export function openReview(kind, { product = null, projectId = null, key = '', ...detail }) {
  const old = get("SELECT id FROM reviews WHERE kind=? AND status='open' AND product IS ? AND project_id IS ? AND json_extract(detail,'$.key')=?", kind, product, projectId, key);
  if (old) { update('reviews', { detail: { key, ...detail } }, { id: old.id }); return old.id; }
  const id = uid('rv_');
  insert('reviews', { id, kind, product, project_id: projectId, detail: { key, ...detail }, created_at: now() });
  return id;
}
export const closeReviews = (kind, product, projectId, by, resolution) =>
  run("UPDATE reviews SET status='resolved', resolution=?, resolved_by=?, resolved_at=? WHERE kind=? AND status='open' AND product IS ? AND project_id IS ?", resolution, by, now(), kind, product, projectId);
