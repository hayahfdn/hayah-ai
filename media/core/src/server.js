import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { DATA, sql, all, get, run, insert, update, audit, openReview, project } from './db.js';
import { config, productConfig, saveConfig, bumpTemplate, secret, setSecret, secretStatus } from './config.js';
import { whatsapp, providers } from './whatsapp.js';
import * as google from './google.js';
import * as claude from './claude.js';
import { receive, processEvents, closeDue, close, registerFile, startUpload, mediaDir } from './intake.js';
import { claim, execute, recover, enqueue, wake } from './jobs.js';
import { asset } from './steps.js';
import { act, resolve, saveEmployee } from './actions.js';
import { summary, where, overdueNotice } from './reports.js';
import { importProjects, setupSystemSheet, syncSystemSheet, STATUS_AR, stageNames } from './projects.js';
import { flush, managers } from './notify.js';
import { linked, aiReady } from './hayah.js';
import { login, enter, session, logout, setUser, users } from './auth.js';
import { sha256, probe } from './media.js';
import { canonicalId, findCoords, HttpError, now, uid, request } from './util.js';

const PUBLIC = path.join(import.meta.dirname, '../public'), INTERNAL = process.env.INTERNAL_TOKEN || '';
if (INTERNAL.length < 24) { console.error('INTERNAL_TOKEN must be set (24+ characters)'); process.exit(1); }
if ((process.env.MASTER_KEY || '').length < 32) { console.error('MASTER_KEY must be set (32+ characters)'); process.exit(1); }
const RANK = { viewer: 0, staff: 1, manager: 2, admin: 3 }, routes = [], health = { claim: null, ai: false };
const route = (method, pattern, role, fn) => routes.push({ method, re: new RegExp('^' + pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), role, fn });
const hash = s => crypto.createHash('sha256').update(s).digest();

async function readBody(req, limit = 2e6) { const c = []; let n = 0; for await (const d of req) { if ((n += d.length) > limit) throw new HttpError(413, 'Request is too large'); c.push(d); } return Buffer.concat(c); }
const json = async req => { const b = await readBody(req); if (!b.length) return {}; try { return JSON.parse(b); } catch { throw new HttpError(400, 'Invalid JSON'); } };
async function saveBody(req, dest) {
  const max = config().intake.maxFileMb * 1e6; let n = 0;
  try { await pipeline(req, new Transform({ transform(c, _, cb) { (n += c.length) > max ? cb(new HttpError(413, 'الملف أكبر من الحد المسموح')) : cb(null, c); } }), fs.createWriteStream(dest)); }
  catch (e) { fs.rmSync(dest, { force: true }); throw e; }
  if (!n) { fs.rmSync(dest, { force: true }); throw new HttpError(400, 'الملف فارغ'); }
}
function sendFile(req, res, file, mime, name) {
  const size = fs.statSync(file).size, r = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? ''), h = { 'content-type': mime, 'accept-ranges': 'bytes', 'cache-control': 'private, max-age=300', 'content-disposition': `inline; filename*=UTF-8''${encodeURIComponent(name)}` };
  if (r && (r[1] || r[2])) {
    const start = r[1] ? Number(r[1]) : Math.max(0, size - Number(r[2])), end = r[1] && r[2] ? Math.min(Number(r[2]), size - 1) : size - 1;
    if (start > end) { res.writeHead(416, { 'content-range': `bytes */${size}` }); return res.end(); }
    res.writeHead(206, { ...h, 'content-range': `bytes ${start}-${end}/${size}`, 'content-length': end - start + 1 }); return fs.createReadStream(file, { start, end }).on('error', () => res.destroy()).pipe(res);
  }
  res.writeHead(200, { ...h, 'content-length': size }); fs.createReadStream(file).on('error', () => res.destroy()).pipe(res);
}

// ---- n8n only (shared token) ----
route('GET', '/internal/whatsapp', 'n8n', ({ url }) => { const c = whatsapp().challenge(url.searchParams); if (c === null) throw new HttpError(403, 'Verification failed'); return { challenge: c }; });
route('POST', '/internal/whatsapp', 'n8n', async ({ req }) => {
  const raw = await readBody(req, 5e6);
  if (!whatsapp().verify(raw, req.headers)) { audit({ workflow: 'WF-01', action: 'webhook with a wrong signature refused', result: 'rejected', actor: 'unknown' }); throw new HttpError(401, 'Invalid signature'); }
  return receive(JSON.parse(raw));
});
// HAYAH checks the signature itself and passes on only the messages of this service's number.
route('POST', '/internal/whatsapp/verified', 'n8n', async ({ req }) => { if (!linked()) throw new HttpError(404, 'Not found'); const r = receive(JSON.parse(await readBody(req, 5e6))); wake(); return r; });
route('POST', '/internal/events/process', 'n8n', async () => ({ messages: await processEvents(), submissions: await closeDue() }));
route('POST', '/internal/jobs/claim', 'n8n', async () => { health.claim = now(); return { jobs: claim() }; });
route('POST', '/internal/jobs/:id/run', 'n8n', ({ p }) => execute(p.id));
route('POST', '/internal/import', 'n8n', async () => linked() || google.connected() && config().sheets.sourceId ? importProjects() : { skipped: true });
route('POST', '/internal/sync', 'n8n', async () => { if (linked()) { health.ai = await aiReady().catch(() => false); await importProjects(); } return syncSystemSheet(); });
route('POST', '/internal/outbox', 'n8n', () => { recover(); return flush(); });
route('POST', '/internal/overdue', 'n8n', () => overdueNotice());
route('POST', '/internal/backup', 'n8n', () => backup());
route('POST', '/internal/errors', 'n8n', async ({ req }) => {
  const b = await json(req), wf = String(b.workflow ?? 'n8n').slice(0, 100), msg = String(b.message ?? 'Unknown error').slice(0, 500);
  audit({ workflow: wf, action: `n8n error at ${String(b.node ?? '').slice(0, 100)}`, result: 'error', error: msg }); openReview('workflow_error', { key: wf, message: `خطأ في ${wf}: ${msg}`, execution: String(b.executionId ?? '') });
  managers(null, `n8n:${wf}:${now().slice(0, 13)}`, `حدث خطأ في ${wf}. راجع لوحة التحكم.`); recover(); return { saved: true };
});
async function backup() {
  const dir = path.join(DATA, 'backups'); fs.mkdirSync(dir, { recursive: true }); const name = `hayah-${now().slice(0, 19).replace(/[T:]/g, '-')}.db`, file = path.join(dir, name);
  sql.prepare('VACUUM INTO ?').run(file); const list = fs.readdirSync(dir).filter(f => /^hayah-.*\.db$/.test(f)).sort(); for (const f of list.slice(0, -14)) fs.rmSync(path.join(dir, f));
  let copied = false; if (google.connected()) { await google.drive.upload({ folderId: (await google.drive.folder(['99 - Backups'])).id, name, path: file, mime: 'application/vnd.sqlite3', sha256: await sha256(file) }); copied = true; }
  // Local copies of delivered projects are removed only after Drive has them.
  const old = new Date(Date.now() - config().drive.keepLocalDays * 864e5).toISOString(); let removed = 0;
  for (const f of all("SELECT f.path FROM files f JOIN projects p ON p.product=f.product AND p.project_id=f.project_id WHERE f.drive_id IS NOT NULL AND p.status='delivered' AND p.delivered_at<?", old)) if (fs.existsSync(f.path)) { fs.rmSync(f.path); removed++; }
  if (linked() && google.connected()) for (const p of all("SELECT product, project_id FROM projects WHERE approved_at IS NOT NULL AND archived_at IS NULL AND status IN ('final_review','blocked','ready','delivering','delivered') LIMIT 50")) enqueue('archive', p.product, p.project_id, { catchUp: true });
  audit({ workflow: 'WF-13', action: `backup ${name}${copied ? ' copied to Drive' : ' (local only)'}` }); return { name, copied, removed };
}

// ---- Sign-in ----
const ROOT = linked() ? process.env.BASE_PATH || '/studio' : '';
const cookie = (t, age) => `hayah=${t}; Path=${ROOT || '/'}; HttpOnly; SameSite=Strict; Max-Age=${age}${process.env.INSECURE_COOKIE === '1' ? '' : '; Secure'}`;
route('POST', '/api/login', null, async ({ req, res }) => { const b = await json(req), s = login(String(b.username ?? ''), String(b.password ?? '')); res.setHeader('set-cookie', cookie(s.token, 12 * 3600)); return { name: s.name, role: s.role }; });
route('POST', '/api/enter', null, async ({ req, res }) => { if (!linked()) throw new HttpError(404, 'Not found'); res.setHeader('set-cookie', cookie(await enter((await json(req)).ticket), 12 * 3600)); return {}; });
route('POST', '/api/logout', 'viewer', ({ req, res }) => { logout(req); res.setHeader('set-cookie', cookie('', 0)); return {}; });
route('GET', '/api/me', 'viewer', ({ user }) => {
  const c = config(); return { name: user.name, role: user.role, linked: linked(), statuses: STATUS_AR, timezone: c.business.timezone,
    products: Object.entries(c.products).map(([id, p]) => ({ id, name: p.name, enabled: p.enabled, stages: p.stages, requireGps: p.requireGps, requireCertificate: p.requireCertificate && !linked() })) };
});

// ---- Projects ----
const view = (p, user) => ({ product: p.product, id: p.project_id, status: p.status, customer: p.customer, country: p.country, contractor: p.contractor, employee: p.employee, ordered: p.ordered_at, received: p.received_at, ready: p.ready_at, delivered: p.delivered_at, updated: p.updated_at, missing: stageNames(p), maps: p.maps_url, duplicate: p.duplicate, final: p.final_url, ...(RANK[user.role] >= 2 ? { phone: p.phone } : {}) });
route('GET', '/api/summary', 'viewer', ({ q }) => ({ ...summary(q), system: { claim: health.claim, failed: get("SELECT count(*) n FROM jobs WHERE status='failed'").n, whatsapp: whatsapp().configured(), google: google.connected(), claude: linked() ? health.ai : claude.connected() } }));
route('GET', '/api/projects', 'viewer', ({ q, user }) => { const [w, a] = where(q), page = Math.max(0, Number(q.page) || 0); return { total: get(`SELECT count(*) n FROM projects WHERE ${w}`, ...a).n, items: all(`SELECT * FROM projects WHERE ${w} ORDER BY coalesce(updated_at,'') DESC, CAST(project_id AS INTEGER) DESC LIMIT 50 OFFSET ?`, ...a, page * 50).map(p => view(p, user)) }; });
route('GET', '/api/projects/:product/:id', 'viewer', ({ p: k, user }) => {
  const p = project(k.product, k.id); if (!p) throw new HttpError(404, 'المشروع غير موجود');
  return { ...view(p, user), lat: p.lat, lng: p.lng, locationOk: Boolean(p.location_ok), duplicateOf: p.duplicate_of, duplicateMeters: p.duplicate_m, inspection: p.inspection_status, report: p.report && JSON.parse(p.report), approvedAt: p.approved_at, approvedBy: p.approved_by, raw: p.raw_url, editing: p.editing_status, edited: p.edited_at,
    plan: p.plan && JSON.parse(p.plan), qc: p.qc && JSON.parse(p.qc), qcStatus: p.qc_status, hasVideo: Boolean(p.final_file && fs.existsSync(p.final_file)), deliveryRef: p.delivery_ref, notes: p.notes, templateVersion: p.template_version,
    files: all('SELECT id, kind, name, mime, size, status, drive_url url, created_at created FROM files WHERE product=? AND project_id=? ORDER BY created_at, rowid', p.product, p.project_id),
    jobs: all('SELECT step, status, attempts, error, run_after next FROM jobs WHERE product=? AND project_id=? AND status<>\'done\' ORDER BY created_at DESC LIMIT 10', p.product, p.project_id),
    log: all('SELECT at, workflow, action, result, error, actor FROM audit WHERE product=? AND project_id=? ORDER BY seq DESC LIMIT 100', p.product, p.project_id) };
});
route('POST', '/api/projects/:product/:id/:action', 'staff', async ({ req, p, user }) => { if (p.action !== 'note' && RANK[user.role] < 2) throw new HttpError(403, 'هذا الإجراء يحتاج صلاحية مدير'); act(p.product, p.id, p.action, await json(req), user.name); return {}; });
route('GET', '/api/projects/:product/:id/video', 'viewer', ({ req, res, p: k }) => { const p = project(k.product, k.id); if (!p?.final_file || !fs.existsSync(p.final_file)) throw new HttpError(404, 'الفيديو غير موجود على الخادم'); sendFile(req, res, p.final_file, 'video/mp4', `${p.project_id}.mp4`); });
route('GET', '/api/files/:id', 'viewer', ({ req, res, p }) => { const f = get('SELECT * FROM files WHERE id=?', p.id); if (!f || !fs.existsSync(f.path)) throw new HttpError(404, 'الملف محفوظ في Google Drive فقط'); sendFile(req, res, f.path, f.mime, f.name); });

// ---- Manual review ----
route('GET', '/api/reviews', 'staff', () => all("SELECT * FROM reviews WHERE status='open' ORDER BY created_at DESC LIMIT 300").map(r => {
  const d = JSON.parse(r.detail); return { id: r.id, kind: r.kind, product: r.product, projectId: r.project_id, created: r.created_at, ...d, files: d.submissionId ? all('SELECT id, kind, name FROM files WHERE submission_id=? LIMIT 12', d.submissionId) : undefined }; }));
route('POST', '/api/reviews/:id/:action', 'manager', async ({ req, p, user }) => { resolve(p.id, p.action, await json(req), user.name); return {}; });
route('GET', '/api/activity', 'staff', ({ q }) => all(`SELECT at, product, project_id id, workflow, action, result, error, actor FROM audit ${q.errors ? "WHERE result='error'" : ''} ORDER BY seq DESC LIMIT 200`));
route('GET', '/api/outbox', 'manager', () => all("SELECT o.id, o.recipient, e.name, o.kind, o.body, o.status, o.error, o.created_at created FROM outbox o LEFT JOIN employees e ON e.phone=o.recipient WHERE o.status<>'sent' ORDER BY o.created_at DESC LIMIT 200").map(o => ({ ...o, body: JSON.parse(o.body).text })));
route('POST', '/api/outbox/:id/:action', 'manager', ({ p }) => { if (!['retry', 'cancel'].includes(p.action)) throw new HttpError(404, 'Not found'); if (!run("UPDATE outbox SET status=?, attempts=0, run_after=? WHERE id=? AND status IN ('failed','unknown','waiting','pending')", p.action === 'retry' ? 'pending' : 'cancelled', now(), p.id).changes) throw new HttpError(409, 'تغيرت حالة الرسالة'); return {}; });

// ---- Upload page ----
route('POST', '/api/uploads', 'staff', async ({ req, user }) => {
  const b = await json(req), id = canonicalId(b.projectId), pc = config().products[b.product]; if (!pc?.enabled) throw new HttpError(400, 'اختر نوع المشروع');
  if (!id || !new RegExp(`^(?:${pc.idPattern})$`).test(id)) throw new HttpError(400, 'رقم المشروع غير صحيح');
  const coords = b.location ? findCoords(b.location) : null; if (b.location && !coords) throw new HttpError(400, 'الموقع غير صحيح'); return { id: startUpload({ product: b.product, projectId: id, coords, user }).id };
});
const own = (id, user) => { const s = get("SELECT * FROM submissions WHERE id=? AND source='web' AND status='open' AND sender=?", id, user.id); if (!s) throw new HttpError(404, 'عملية الرفع غير موجودة أو انتهت'); return s; };
route('PUT', '/api/uploads/:id/files', 'staff', async ({ req, p, q, user }) => {
  const s = own(p.id, user), name = path.basename(String(q.name || 'file')).slice(0, 150), dest = path.join(mediaDir(s.id), uid('f_') + (path.extname(name).toLowerCase().match(/^\.[a-z0-9]{2,5}$/)?.[0] ?? '.bin'));
  await saveBody(req, dest); try { return { id: await registerFile({ submission: s, file: dest, name, certificate: q.certificate === '1' }) }; } catch (e) { fs.rmSync(dest, { force: true }); throw new HttpError(400, e.message); }
});
route('POST', '/api/uploads/:id/finish', 'staff', ({ p, user }) => { const s = own(p.id, user); if (s.lat == null && !get('SELECT 1 x FROM files WHERE submission_id=?', s.id)) throw new HttpError(400, 'أضف ملفاً أو موقعاً على الأقل'); return close(s.id); });

// ---- Settings ----
const SLOTS = { logo: 'photo', music1: 'audio', music2: 'audio', outro: 'video' };
route('GET', '/api/settings', 'admin', () => ({ config: config(), secrets: secretStatus(), providers, users: users(), employees: all('SELECT phone, name, products, active, last_inbound FROM employees ORDER BY name').map(e => ({ ...e, products: JSON.parse(e.products) })), linked: linked(), assets: Object.keys(SLOTS).map(s => ({ slot: s, name: asset(s) && get('SELECT name FROM assets WHERE slot=?', s).name })) }));
route('PUT', '/api/settings', 'admin', async ({ req, user }) => { const b = await json(req), before = config().drive.rootId + config().drive.rootName; const c = saveConfig(b, user.name); if (c.drive.rootId + c.drive.rootName !== before) google.drive.forget(); return c; });
route('PUT', '/api/secrets/:name', 'admin', async ({ req, p, user }) => { setSecret(p.name, String((await json(req)).value ?? '').trim(), user.name); return secretStatus(); });
route('PUT', '/api/employees', 'admin', async ({ req, user }) => { saveEmployee(await json(req), user.name); return {}; });
route('PUT', '/api/users', 'admin', async ({ req, user }) => { setUser(await json(req), user); return {}; });
route('PUT', '/api/assets/:slot', 'admin', async ({ req, p, q, user }) => {
  if (!SLOTS[p.slot]) throw new HttpError(404, 'Not found'); const dir = path.join(DATA, 'assets'); fs.mkdirSync(dir, { recursive: true });
  const dest = path.join(dir, uid(`${p.slot}_`) + (path.extname(String(q.name)).toLowerCase().match(/^\.[a-z0-9]{2,5}$/)?.[0] ?? '')); await saveBody(req, dest);
  const m = await probe(dest), audio = SLOTS[p.slot] === 'audio' && await hasAudio(dest);
  if (SLOTS[p.slot] === 'audio' ? !audio : !(m.ok && m.type === SLOTS[p.slot])) { fs.rmSync(dest); throw new HttpError(400, 'نوع الملف غير مناسب'); }
  run('INSERT INTO assets(slot,name,path,sha256,updated_at,updated_by) VALUES(?,?,?,?,?,?) ON CONFLICT(slot) DO UPDATE SET name=excluded.name,path=excluded.path,sha256=excluded.sha256,updated_at=excluded.updated_at,updated_by=excluded.updated_by', p.slot, path.basename(String(q.name || p.slot)), dest, await sha256(dest), now(), user.name);
  for (const t of Object.keys(config().templates)) bumpTemplate(t, user.name); audit({ workflow: 'settings', action: `asset ${p.slot} changed`, actor: user.name }); return {};
});
const hasAudio = async f => { const { exec } = await import('./media.js'); try { return (await exec('ffprobe', ['-v', 'error', '-protocol_whitelist', 'file', '-select_streams', 'a', '-show_entries', 'stream=codec_name', '-of', 'csv=p=0', f])).out.length > 0; } catch { return false; } };
route('POST', '/api/test/:what', 'admin', async ({ p }) => {
  const c = config();
  if (p.what === 'claude') return { message: `متصل: ${await claude.ping()}` };
  if (p.what === 'drive') return { message: 'متصل، وصلاحية الكتابة موجودة', url: (await google.drive.check()).url };
  if (p.what === 'sheet') { if (!linked() && !c.sheets.sourceId) throw new HttpError(400, 'أدخل معرّف جدول المشاريع أولاً'); const r = await importProjects(); return { message: `تمت قراءة ${r.projects} مشروع${r.duplicates ? `، و${r.duplicates} رقم مكرر` : ''}` }; }
  if (p.what === 'whatsapp') { if (!whatsapp().configured()) throw new HttpError(400, 'بيانات واتساب غير مكتملة'); const r = await (await request(`${process.env.WHATSAPP_BASE || 'https://graph.facebook.com'}/${c.whatsapp.apiVersion}/${c.whatsapp.phoneNumberId}?fields=display_phone_number,verified_name,quality_rating`, { headers: { authorization: `Bearer ${secret('WHATSAPP_TOKEN')}` }, label: 'WhatsApp' })).json(); return { message: `متصل: ${r.verified_name ?? ''} ${r.display_phone_number ?? ''}` }; }
  throw new HttpError(404, 'Not found');
});
route('POST', '/api/system-sheet', 'admin', async ({ user }) => {
  if (!config().sheets.systemId) { const s = await google.sheets.create('HAYAH Media System', ['Activity Log']); saveConfig({ sheets: { systemId: s.id } }, user.name); }
  await setupSystemSheet(); await syncSystemSheet(); return { url: `https://docs.google.com/spreadsheets/d/${config().sheets.systemId}` };
});
// Google sign-in. The state value ties the answer to the admin who started it.
const states = new Map(), redirect = () => { const u = config().business.publicUrl; if (!u) throw new HttpError(400, 'أدخل عنوان النظام (publicUrl) أولاً'); return `${u.replace(/\/$/, '')}/api/google/callback`; };
route('POST', '/api/google/start', 'admin', ({ user }) => {
  if (!secret('GOOGLE_CLIENT_ID') || !secret('GOOGLE_CLIENT_SECRET')) throw new HttpError(400, 'أدخل بيانات Google OAuth أولاً');
  const s = crypto.randomBytes(24).toString('base64url'); states.set(s, { user: user.name, until: Date.now() + 600000 });
  return { url: `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({ client_id: secret('GOOGLE_CLIENT_ID'), redirect_uri: redirect(), response_type: 'code', scope: google.SCOPES, access_type: 'offline', prompt: 'consent', state: s })}` };
});
route('GET', '/api/google/callback', null, async ({ q, res }) => {
  const s = states.get(q.state); states.delete(q.state); if (!s || s.until < Date.now() || !q.code) throw new HttpError(400, 'انتهت صلاحية الربط. ابدأ من جديد.');
  const r = await (await request(process.env.GOOGLE_TOKEN_URL || 'https://oauth2.googleapis.com/token', { method: 'POST', idempotent: false, label: 'Google sign-in', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ code: q.code, client_id: secret('GOOGLE_CLIENT_ID'), client_secret: secret('GOOGLE_CLIENT_SECRET'), redirect_uri: redirect(), grant_type: 'authorization_code' }).toString() })).json();
  if (!r.refresh_token) throw new HttpError(400, 'لم يصل رمز دائم من Google. أعد المحاولة.'); setSecret('GOOGLE_REFRESH_TOKEN', r.refresh_token, s.user);
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(`<!doctype html><meta http-equiv="refresh" content="0;url=${ROOT}/#settings">`);
});
route('GET', '/health', null, () => { get('SELECT 1 x'); return { ok: true }; });

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.ttf': 'font/ttf', '.png': 'image/png' };
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  for (const [k, v] of Object.entries({ 'x-content-type-options': 'nosniff', 'referrer-policy': 'same-origin', 'x-frame-options': 'DENY', 'content-security-policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; media-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'" })) res.setHeader(k, v);
  try {
    let pathname; try { pathname = decodeURIComponent(url.pathname); } catch { throw new HttpError(400, 'Bad path'); }
    const r = routes.find(x => x.method === req.method && x.re.test(url.pathname));
    if (!r) {
      if (req.method !== 'GET' || pathname.startsWith('/api/') || pathname.startsWith('/internal/')) throw new HttpError(404, 'Not found');
      const f = pathname.startsWith('/fonts/') ? path.join(PUBLIC, '../assets', path.normalize(pathname)) : path.join(PUBLIC, path.normalize(pathname === '/' ? '/index.html' : pathname));
      if (!(f.startsWith(PUBLIC + path.sep) || f.startsWith(path.join(PUBLIC, '../assets/fonts') + path.sep)) || !TYPES[path.extname(f)] || !fs.existsSync(f)) throw new HttpError(404, 'Not found');
      res.writeHead(200, { 'content-type': TYPES[path.extname(f)], 'cache-control': pathname.startsWith('/fonts/') ? 'public, max-age=604800' : 'no-cache' }); return fs.createReadStream(f).pipe(res);
    }
    let user = null;
    if (r.role === 'n8n') { if (!crypto.timingSafeEqual(hash(req.headers.authorization ?? ''), hash(`Bearer ${INTERNAL}`))) throw new HttpError(401, 'Unauthorized'); }
    else {
      // Browsers cannot add this header from another site without permission, which stops forged requests.
      if (req.method !== 'GET' && req.headers['x-requested-with'] !== 'hayah') throw new HttpError(403, 'Forbidden');
      if (r.role) { user = await session(req); if (!user) { if (linked()) res.setHeader('x-sign-in', '/media-studio'); throw new HttpError(401, 'سجّل الدخول أولاً'); } if (RANK[user.role] < RANK[r.role]) throw new HttpError(403, 'ليست لديك صلاحية'); }
    }
    const params = Object.fromEntries(Object.entries(r.re.exec(url.pathname).groups ?? {}).map(([k, v]) => [k, decodeURIComponent(v)]));
    const out = await r.fn({ req, res, url, user, p: params, q: Object.fromEntries(url.searchParams) });
    if (!res.headersSent) { res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(out ?? {})); }
  } catch (e) {
    const status = e.status >= 400 && e.status < 600 && (e instanceof HttpError || e.status === 400) ? e.status : 500;
    if (status === 500) console.error(now(), req.method, url.pathname, e.message);
    if (res.headersSent) return res.destroy();
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', connection: 'close' }); res.end(JSON.stringify({ error: e.message }));
  }
});
server.requestTimeout = 0; server.headersTimeout = 30000;       // large uploads on slow connections
recover(true); if (linked()) aiReady().then(v => { health.ai = v; }, () => {});
server.listen(Number(process.env.PORT || 8080), () => console.log(`hayah-core listening on ${server.address().port}`));
for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => { server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 5000).unref(); });
