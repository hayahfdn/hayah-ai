// End-to-end test of this service joined to the HAYAH system: the real API and worker on a real PostgreSQL database, the real
// nginx configuration, and stand-ins only for WhatsApp, Google and Claude. DRIVER=n8n sends the work through a running n8n.
//   HAYAH_PY=<python with backend/requirements.txt> DB_URL=postgresql+psycopg://...   (this database is emptied) node test/joined.mjs
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { startEmulators } from './emulators.mjs';
import { makeMedia, pdf, phoneOf, sign, run, sleep } from './lib.mjs';

const N8N = process.env.DRIVER === 'n8n', WORK = path.resolve(process.env.WORK || '/tmp/hayah-joined'), CORE = path.join(import.meta.dirname, '../core'), REPO = path.join(import.meta.dirname, '../..'), BACK = path.join(REPO, 'backend');
const EMU = Number(process.env.EMU_PORT || 9300), PORT = Number(process.env.CORE_PORT || 9380), API = Number(process.env.API_PORT || 9381), WEB = Number(process.env.WEB_PORT || 9382);
const TOKEN = 'test-internal-token-1234567890-abcdef', SECRET = 'test-app-secret', PASS = 'Demo-Pass-2026', NODE = process.execPath, PY = process.env.HAYAH_PY || 'python3', site = `http://127.0.0.1:${WEB}`, SITE = 'https://hayah.example.org';
if (!process.env.DB_URL) throw new Error('DB_URL is needed. The database is emptied.');
for (const d of ['data', 'hayah', 'nginx']) { fs.rmSync(path.join(WORK, d), { recursive: true, force: true }); fs.mkdirSync(path.join(WORK, d), { recursive: true }); }
const { st, stop } = await startEmulators(EMU), clip = makeMedia(path.join(WORK, 'media')), E = `http://127.0.0.1:${EMU}`, log = n => path.join(WORK, n + '.log');
for (const n of ['core', 'api', 'worker', 'nginx']) fs.rmSync(log(n), { force: true });

// ---- the HAYAH system ----
const henv = { PATH: process.env.PATH, HOME: WORK, PYTHONPATH: BACK, HAYAH_ENV: 'test', HAYAH_DATABASE_URL: process.env.DB_URL, HAYAH_MOCK_DATA_DIR: path.join(WORK, 'hayah'), HAYAH_SECRETS_DIR: path.join(WORK, 'hayah'), HAYAH_WHATSAPP_VERIFY_TOKEN: 'verify-me', HAYAH_WHATSAPP_APP_SECRET: SECRET, HAYAH_AI_BACKEND: 'anthropic', HAYAH_ANTHROPIC_API_KEY: 'test-claude',
  HAYAH_MEDIA_URL: `http://127.0.0.1:${PORT}`, HAYAH_MEDIA_TOKEN: TOKEN, HAYAH_MEDIA_PUBLIC_URL: SITE, HAYAH_MEDIA_WHATSAPP_PHONE_ID: '1000000001' };
const py = (...a) => execFileSync(PY, a, { cwd: BACK, env: henv, stdio: ['ignore', 'pipe', 'inherit'] }).toString();
py('-c', "from sqlalchemy import text; from app.db import get_engine; c=get_engine().connect(); c.execute(text('drop schema public cascade')); c.execute(text('create schema public')); c.commit()");
py('-m', 'alembic', 'upgrade', 'head'); py('-m', 'app.cli', 'seed-demo');
const until = async (what, fn, ms = Number(process.env.WAIT || 60000)) => { const t = Date.now(); for (;;) { let v; try { v = await fn(); } catch (e) { if (Date.now() - t > ms) throw e; } if (v) return v; if (Date.now() - t > ms) throw new Error(`timeout: ${what}`); await sleep(250); } };
const bootApi = async () => { const p = run(PY, ['-m', 'uvicorn', 'app.main:app', '--port', String(API), '--log-level', 'warning'], henv, log('api'), BACK); await until('HAYAH API', async () => (await fetch(`http://127.0.0.1:${API}/api/health`)).ok); return p; };
let api = await bootApi(); const worker = run(PY, ['-m', 'app.worker'], henv, log('worker'), BACK);

// ---- nginx, with the file the site really uses ----
const ng = path.join(WORK, 'nginx'), conf = fs.readFileSync(path.join(REPO, 'frontend/nginx.conf'), 'utf8').replace('listen 80;', `listen 127.0.0.1:${WEB};`).replaceAll('http://api:8000', `http://127.0.0.1:${API}`).replace('http://media:8080', `http://127.0.0.1:${PORT}`).replace('/usr/share/nginx/html', path.join(REPO, 'frontend/dist')).replaceAll('rate=20r/s', 'rate=200r/s').replace('rate=10r/m', 'rate=100r/s');
fs.writeFileSync(path.join(ng, 'nginx.conf'), `daemon off; pid ${ng}/pid; error_log ${log('nginx')} warn; events {} http { include /etc/nginx/mime.types; access_log off; client_body_temp_path ${ng}/b; proxy_temp_path ${ng}/p; fastcgi_temp_path ${ng}/f; uwsgi_temp_path ${ng}/u; scgi_temp_path ${ng}/s;\n${conf}}`);
const web = run('nginx', ['-c', path.join(ng, 'nginx.conf')], { PATH: process.env.PATH + ':/usr/sbin' }, log('nginx'), ng);

// ---- this service, started like its container ----
const env = { PATH: process.env.PATH, DATA_DIR: path.join(WORK, 'data'), PORT: String(PORT), HAYAH_URL: `http://127.0.0.1:${API}`, PUBLIC_URL: SITE, INTERNAL_TOKEN: TOKEN, MASTER_KEY: 'm'.repeat(40), INSECURE_COOKIE: '1', RETRY_SCALE: '0.1', GOOGLE_SHEETS_BASE: E, GOOGLE_DRIVE_BASE: E, GOOGLE_TOKEN_URL: `${E}/token`, WHATSAPP_BASE: E, CLAUDE_API_BASE: E, GOOGLE_TOKEN_FILE: path.join(WORK, 'hayah/google-oauth-token.json'),
  N8N_WAKE_URL: N8N ? `${process.env.N8N_URL}/webhook/hayah-wake` : `${E}/n8n-wake` };
const boot = async () => { const p = run(NODE, ['src/server.js'], env, log('core'), CORE); await until('media service', async () => (await fetch(`http://127.0.0.1:${PORT}/health`)).ok, 15000); return p; };
let core = await boot();
const internal = async (p, body) => { const r = await fetch(`http://127.0.0.1:${PORT}/internal/${p}`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: body && JSON.stringify(body) }); return { status: r.status, data: await r.json() }; };
let stopDriver = false; const driver = N8N ? null : (async () => { while (!stopDriver) { try { await internal('events/process'); for (const j of (await internal('jobs/claim')).data.jobs) internal(`jobs/${j.jobId}/run`).catch(() => {}); await internal('outbox'); } catch { /* restarting */ } await sleep(200); } })();

// ---- people: everyone signs in to HAYAH only, through nginx ----
const ok = r => { if (r.status >= 300) throw new Error(`HTTP ${r.status} ${JSON.stringify(r.data)}`); return r.data; }, check = (c, m) => { if (!c) throw new Error(m); };
const req = async (method, p, body, headers = {}) => { const raw = Buffer.isBuffer(body) || body instanceof FormData, r = await fetch(site + p, { method, redirect: 'manual', headers: { ...(raw || body === undefined ? {} : { 'content-type': 'application/json' }), ...headers }, body: body === undefined ? undefined : raw ? body : JSON.stringify(body) }); const t = await r.text(); let data; try { data = JSON.parse(t); } catch { data = t; } return { status: r.status, data, headers: r.headers }; };
const bearer = {}, jar = {};
const hayah = who => (m, p, b) => req(m, p, b, { authorization: bearer[who] }), studio = who => (m, p, b, h = {}) => req(m, '/studio' + p, b, { 'x-requested-with': 'hayah', cookie: jar[who] ?? '', ...h });
const enter = async (who, ticket) => { const r = await studio(who)('POST', '/api/enter', { ticket }); const c = r.headers.get('set-cookie'); if (c) jar[who] = c.split(';')[0]; return { ...r, cookie: c }; };
for (const who of ['admin', 'manager', 'staff', 'viewer']) bearer[who] = 'Bearer ' + ok(await req('POST', '/api/auth/login', { email: `${who}@hayah.local`, password: PASS })).access_token;
const ticketOf = async who => ok(await hayah(who)('POST', '/api/media-studio/ticket')).ticket;

// ---- cases ----
const results = [], ONLY = process.env.ONLY ? process.env.ONLY.split(',') : null;
async function test(id, name, expect, fn) { if (ONLY && !ONLY.includes(id)) return; const t = Date.now(); try { const note = await fn(); results.push({ id, name, expect, pass: true, note, seconds: +((Date.now() - t) / 1000).toFixed(1) }); console.log(`PASS ${id} ${name} (${results.at(-1).seconds}s)\n     ${note ?? ''}`); } catch (e) { results.push({ id, name, expect, pass: false, note: e.message }); console.log(`FAIL ${id} ${name}\n     ${e.stack.split('\n').slice(0, 3).join('\n     ')}`); } }
const EMP = '962790000001', MGR = '962790000009', manager = studio('manager'), admin = studio('admin'), hman = hayah('manager'), hadm = hayah('admin');
const get = async (id, product = 'wells') => { const r = await manager('GET', `/api/projects/${product}/${encodeURIComponent(id)}`); return r.status === 200 ? r.data : null; };
const state = (id, s, product) => until(`${id} ${s}`, async () => { const p = await get(id, product); return p && [].concat(s).includes(p.status) && !p.jobs.some(j => ['running', 'pending'].includes(j.status)) && p; });
const review = (kind, id) => until(`review ${kind} ${id}`, async () => ok(await manager('GET', '/api/reviews')).find(r => r.kind === kind && (!id || r.projectId === id)));
const texts = to => st.sent.filter(m => !to || m.to === to).map(m => m.text?.body ?? m.interactive?.body.text ?? m[m.type]?.caption ?? ''), said = (to, ...w) => until(`message to ${to}: ${w.join(' ')}`, () => texts(to).find(t => w.every(x => t.includes(x))));
const post = async (payload, signature) => { const raw = JSON.stringify(payload); return (await fetch(site + '/webhooks/whatsapp', { method: 'POST', headers: { 'content-type': 'application/json', 'x-hub-signature-256': signature ?? sign(raw, SECRET) }, body: raw })).status; };
const send = async (...l) => { for (const m of l) check(await post(m) === 200, 'webhook refused'); };
const e1 = phoneOf(st, EMP, 'Emp', SECRET), boss = phoneOf(st, MGR, 'Boss', SECRET), STAGES = ['arrival', 'first_strike', 'drilling', 'water_out', 'pump_bricks', 'cement', 'paint_plaque', 'dua', 'opening'], gps = i => [23.7 + i * 0.01, 90.4];
const full = (id, i, { skip = [] } = {}) => [e1.text(`بئر ${id}`), ...STAGES.filter(s => !skip.includes(s)).map(s => e1.video(clip(s, String(id)))), e1.photo(clip('photo', String(id))), e1.location(...(Array.isArray(i) ? i : gps(i)))];
const video = async (id, kind = 'well') => ok(await hman('GET', `/api/videos/order/${kind}/${id}`)), history = async id => ok(await hman('GET', `/api/projects/${id}/history`)), confirmations = async id => ok(await hman('GET', '/api/delivery')).filter(d => d.well_id === id);
const sync = async () => { check((await internal('import')).status === 200, 'sync failed'); }, sha = b => crypto.createHash('sha256').update(b).digest('hex');
const decide = async (id, approve) => { const d = await until(`confirmation ${id}`, async () => (await confirmations(id)).find(x => x.status === 'pending')); ok(await hman('POST', `/api/delivery/${d.id}/decision`, { approve, note: 'test' })); return d; };
const google = on => on ? fs.writeFileSync(env.GOOGLE_TOKEN_FILE, JSON.stringify({ client_id: 'cid', client_secret: 'cs', refresh_token: 'rt', token_uri: 'x' })) : fs.rmSync(env.GOOGLE_TOKEN_FILE, { force: true });

const WELLS = [9101, 9102, 9103, 9104, 9105, 9106, 9107, 9108, 9109, 9110, 9111];
for (const n of WELLS) ok(await hadm('POST', '/api/projects', { well_id: n, customer_name: `عميل ${n}`, country: 'Bangladesh', order_date: '2026-12-01', sale_amount: 650, cost: 420 }));
ok(await hadm('POST', '/api/sacrifices', { sacrifice_no: 9101, donor_name: 'أضحية بنفس الرقم', order_date: '2026-12-01', cost: 100, sale_price: 200 }));

await test('J01', 'One sign-in', 'The HAYAH login opens the page. A pass works once, viewers and strangers are refused, internal addresses are closed from outside', async () => {
  check(ok(await hadm('GET', '/api/nav')).media_studio === true, 'menu entry missing'); check((await admin('GET', '/api/me')).status === 401, 'open without sign-in');
  const t = await ticketOf('admin'), first = await enter('admin', t); check(first.status === 200 && /HttpOnly/.test(first.cookie) && /Path=\/studio/.test(first.cookie), 'cookie ' + first.cookie); check((await enter('x', t)).status === 401, 'pass worked twice');
  check((await enter('x', t.slice(0, -4) + 'AAAA')).status === 401, 'forged pass'); for (const who of ['manager', 'staff']) ok(await enter(who, await ticketOf(who)));
  check((await hayah('viewer')('POST', '/api/media-studio/ticket')).status === 403, 'viewer got a pass'); const roles = []; for (const who of ['admin', 'manager', 'staff']) roles.push(ok(await studio(who)('GET', '/api/me')).role); check(roles.join() === 'admin,manager,staff', roles.join());
  check((await req('POST', '/studio/internal/jobs/claim', {}, { authorization: `Bearer ${TOKEN}` })).status === 404, 'internal address open'); check(typeof (await req('GET', '/internal/media/orders/wells', undefined, { authorization: `Bearer ${TOKEN}` })).data === 'string', 'order list open from outside');
  check((await admin('POST', '/api/login', { username: 'admin', password: 'x' })).status === 403, 'second login exists'); check((await studio('staff')('GET', '/api/settings')).status === 403, 'staff reads settings'); return 'admin, manager and team member entered with their HAYAH accounts';
});
if (!jar.admin) throw new Error('no sign-in, nothing else can run');
const small = { width: 270, height: 480, fps: 15, preset: 'ultrafast', introSeconds: 2, outroSeconds: 2, clipSeconds: 1.5, photoSeconds: 1, hookSeconds: 1, transition: 0.3 }, notify = { managers: [MGR], ready: [MGR] }, sacStages = [{ id: 'arrival', ar: 'الوصول', en: 'arrival', required: true }, { id: 'opening', ar: 'التوزيع', en: 'opening', required: true }];
for (const [k, v] of Object.entries({ WHATSAPP_TOKEN: 'test-wa-token', WHATSAPP_APP_SECRET: SECRET, WHATSAPP_VERIFY_TOKEN: 'verify-me' })) ok(await admin('PUT', `/api/secrets/${k}`, { value: v }));
ok(await admin('PUT', '/api/settings', { whatsapp: { phoneNumberId: '1000000001' }, intake: { quietMinutes: 0.04 }, templates: { wells: small, sacrifices: small }, products: { wells: { notify }, sacrifices: { notify, enabled: true, requireGps: false, stages: sacStages } } }));
for (const [phone, name] of [[EMP, 'موظف أول'], [MGR, 'مدير']]) ok(await admin('PUT', '/api/employees', { phone, name, products: [] }));
google(true); ok(await admin('POST', '/api/test/sheet')); ok(await admin('POST', '/api/test/drive')); ok(await admin('POST', '/api/test/claude')); await send(boss.text('مرحبا'));

await test('J02', 'Orders come from HAYAH', 'Real orders appear without prices, sample orders do not, an unknown number creates nothing anywhere', async () => {
  const l = ok(await manager('GET', '/api/projects?product=wells')); check(l.total === WELLS.length, `${l.total} wells`); check(l.items.every(p => p.customer.startsWith('عميل')), 'names'); const raw = JSON.stringify(ok(await (await fetch(`http://127.0.0.1:${API}/internal/media/orders/wells`, { headers: { authorization: `Bearer ${TOKEN}` } })).json().then(data => ({ status: 200, data })))); check(!/650|420|sale|cost/.test(raw), 'money in the order list');
  await send(e1.text('بئر 9999'), e1.video(clip('arrival', '9999'))); await said(EMP, '9999 غير موجود'); await review('unknown_project', '9999'); check((await hman('GET', '/api/projects/9999')).status === 404 && !(await get('9999')), 'an order was created'); return `${l.total} wells read, 9999 refused with an alert`;
});
await test('J03', 'Complete project', 'Upload, inspection, edit, first template approval, then the same file is in HAYAH as ready for delivery, with the timeline and AI cost', async () => {
  await send(...full(9101, 1)); let p = await state('9101', 'final_review'); check((await video(9101)).status === 'not_uploaded', 'sent before approval'); check((await studio('staff')('POST', `/api/reviews/${(await review('template', '9101')).id}/approve_video`, {})).status === 403, 'team member approved the template');
  ok(await manager('POST', `/api/reviews/${(await review('template', '9101')).id}/approve_video`, {})); p = await state('9101', 'ready'); const v = await video(9101); check(v.status === 'ready_for_delivery', 'HAYAH status ' + v.status);
  const link = ok(await hman('GET', `/api/videos/file/${v.current_media_id}/link`)), url = link.url ?? link.link ?? link.path ?? Object.values(link)[0], a = Buffer.from(await (await fetch(site + url)).arrayBuffer()), b = Buffer.from(await (await fetch(`${site}/studio/api/projects/wells/9101/video`, { headers: { cookie: jar.manager } })).arrayBuffer()); check(a.length > 10000 && sha(a) === sha(b), `files differ ${a.length} ${b.length}`);
  const h = JSON.stringify(await history(9101)); for (const w of ['وصلت مواد', 'Google Drive']) check(h.includes(w), 'timeline lacks ' + w); const pr = ok(await hman('GET', '/api/projects/9101')); check(pr.delivery_status !== 'delivered', 'marked delivered'); const cost = ok(await hadm('GET', '/api/settings')).ai_cost_this_month_usd; check(cost > 0, 'AI cost not recorded'); await said(MGR, 'جاهز للتسليم: المشروع 9101'); return `same ${a.length} bytes on both sides, AI cost ${cost}$ counted in HAYAH, order not marked delivered`;
});
await test('J04', 'Location within 50 m', 'Alert, not rejected, HAYAH gets the video only after approval', async () => {
  const [a, b] = gps(1); await send(...full(9102, [a + 0.0003, b])); const p = await state('9102', 'blocked'); check(p.duplicateOf === '9101', 'duplicate'); check((await video(9102)).status === 'not_uploaded', 'sent early'); ok(await manager('POST', `/api/reviews/${(await review('duplicate_location', '9102')).id}/approve_location`, {})); await state('9102', 'ready'); check((await video(9102)).status === 'ready_for_delivery', 'video'); return `alert at ${p.duplicateMeters} m from 9101, released after approval`;
});
await test('J05', 'Delivery confirmation', 'The message waits for a manager in HAYAH, keeps its own time, and approval reaches both sides', async () => {
  const m = e1.text('9101 تم التسليم'), at = new Date(Number(m.entry[0].changes[0].value.messages[0].timestamp) * 1000).toISOString(); await send(m, m); let p = await state('9101', 'delivering'); check(p.delivered === at, `${p.delivered} is not ${at}`); check(ok(await hman('GET', '/api/projects/9101')).delivery_status !== 'delivered', 'delivered without approval');
  await send(e1.text('9101 تم التسليم')); await sleep(1500); check((await confirmations(9101)).length === 1, 'two confirmations'); const d = await decide(9101, true); check(d.notes?.includes(at.slice(0, 19)), 'time not kept: ' + d.notes); check(ok(await hman('GET', '/api/projects/9101')).delivery_status === 'delivered', 'HAYAH'); await sync(); p = await state('9101', 'delivered'); check(p.delivered === at, 'time changed'); return `message time ${at} kept, one confirmation from 3 messages`;
});
await test('J06', 'Rejected delivery', 'The project goes back to ready with a review item, a new message starts again', async () => {
  await send(e1.text('9102 تم التسليم')); await state('9102', 'delivering'); await decide(9102, false); await sync(); await state('9102', 'ready'); await review('delivery_problem', '9102'); await send(e1.text('9102 تم التسليم')); await state('9102', 'delivering'); await decide(9102, true); await sync(); await state('9102', 'delivered'); return 'rejected, sent again, approved';
});
await test('J07', 'Project number changed in HAYAH', 'The media follows the order, also when two orders swap numbers', async () => {
  await send(...full(9103, 3)); await state('9103', 'ready'); await send(...full(9104, 4)); await state('9104', 'ready'); const files = (await get('9103')).files.map(f => f.id).sort().join(), files4 = (await get('9104')).files.map(f => f.id).sort().join(), num = (a, b) => hadm('PATCH', `/api/projects/${a}/number`, { new_number: b }).then(ok);
  await num(9103, 9203); await sync(); check(!(await get('9103')) && (await get('9203')).files.map(f => f.id).sort().join() === files, 'rename lost files'); await review('number_changed', '9203');
  await num(9203, 9999777); await num(9104, 9203); await num(9999777, 9104); await sync(); check((await get('9104')).files.map(f => f.id).sort().join() === files && (await get('9203')).files.map(f => f.id).sort().join() === files4, 'swap mixed the files'); return '9103 to 9203, then 9203 and 9104 swapped, every file stayed with its order';
});
await test('J08', 'Monthly AI limit reached', 'Nothing is spent, the work waits with a clear reason and continues after the limit is raised', async () => {
  const set = v => hadm('PUT', '/api/settings/ai', { ai_enabled: true, monthly_budget_usd: v, min_confidence: 0.9 }).then(ok), before = st.inspections.length; await set(0); await send(...full(9105, 5)); const r = await review('job_failed', '9105'); check(/حد الإنفاق/.test(r.message + JSON.stringify(r)), 'reason: ' + JSON.stringify(r)); check(st.inspections.length === before, 'Claude was called');
  await set(20); ok(await manager('POST', `/api/reviews/${r.id}/retry`, {})); await state('9105', 'ready'); return 'stopped at the limit, finished after it was raised';
});
await test('J09', 'No Google Drive connected yet', 'The project still finishes, files stay on the server and are archived once Drive is connected', async () => {
  google(false); await send(...full(9106, 6)); let p = await state('9106', 'ready'); check(p.files.every(f => !f.url), 'a file claims to be in Drive'); check((await video(9106)).status === 'ready_for_delivery', 'video'); google(true); check((await internal('backup')).data.copied, 'backup'); p = await until('archive', async () => { const x = await get('9106'); return x.files.every(f => f.url || f.kind === 'other') && x; }); return `finished without Drive, ${p.files.filter(f => f.url).length} files archived later`;
});
await test('J10', 'A person already uploaded the final video', 'It is never replaced, a person decides', async () => {
  const mine = fs.readFileSync(clip('dua', 'person')), f = new FormData(); f.append('file', new Blob([mine], { type: 'video/mp4' }), '9107.mp4'); ok(await hman('POST', '/api/videos/order/well/9107', f)); const before = (await video(9107)).current_media_id;
  await sync(); await send(...full(9107, 7)); const r = await review('job_failed', '9107').catch(() => null), p = await get('9107'); check((await video(9107)).current_media_id === before, 'the video was replaced'); check(p.status !== 'ready', 'announced as ready'); return r ? `kept, review item: ${r.message}` : `kept, project status ${p.status}`;
});
await test('J11', 'Person blocked in HAYAH', 'Their open page stops working too', async () => {
  const staff = studio('staff'); ok(await staff('GET', '/api/projects')); const u = ok(await hadm('GET', '/api/users')).find(x => x.email === 'staff@hayah.local'); ok(await hadm('PATCH', `/api/users/${u.id}`, { is_active: false }));
  const d = new DatabaseSync(path.join(env.DATA_DIR, fs.readdirSync(env.DATA_DIR).find(f => f.endsWith('.db')))); d.exec("PRAGMA busy_timeout=5000; UPDATE sessions SET checked_at='2020-01-01T00:00:00.000Z'"); d.close();      // as if five minutes had passed
  const r = await staff('GET', '/api/projects'); check(r.status === 401 && r.headers.get('x-sign-in') === '/media-studio', `still open: ${r.status}`); ok(await manager('GET', '/api/projects')); return 'refused at the next check, others keep working';
});
await test('J12', 'WhatsApp messages are shared correctly', 'Only the media number goes to this page, other numbers and forged calls behave as before', async () => {
  const other = e1.text('9111 تم التسليم'), mine = e1.text('9111'), idOf = m => m.entry[0].changes[0].value.messages[0].id; other.entry[0].changes[0].value.metadata.phone_number_id = '2000000002'; await send(other, mine);
  const d = new DatabaseSync(path.join(env.DATA_DIR, fs.readdirSync(env.DATA_DIR).find(f => f.endsWith('.db'))), { readOnly: true }), has = m => d.prepare('SELECT 1 x FROM events WHERE id=?').get(idOf(m));
  await until('own message', () => has(mine)); await sleep(1500); check(!has(other), 'another number reached this page'); d.close(); check(await post(e1.text('9111'), 'sha256=' + '0'.repeat(64)) === 401, 'forged');
  const kept = JSON.parse(py('-c', "import json; from sqlalchemy import select; from app.db import SessionLocal; from app.models import InboundMessage as M; print(json.dumps(list(SessionLocal().scalars(select(M.external_id)))))")); check(kept.includes(idOf(other)) && !kept.includes(idOf(mine)), 'HAYAH intake: ' + kept); return 'each number reached only its own side, the forged call was refused';
});
await test('J13', 'HAYAH restarts during the work', 'Messages and finished videos wait and arrive once', async () => {
  await send(...full(9108, 8)); await until('rendering', async () => (await get('9108'))?.editing === 'Rendering'); api.kill('SIGKILL'); await api.done; await sleep(6000); api = await bootApi(); for (const who of ['admin', 'manager']) if (!(await studio(who)('GET', '/api/me')).data.role) await enter(who, await ticketOf(who));
  await state('9108', 'ready').catch(async () => { const r = await review('job_failed', '9108'); ok(await manager('POST', `/api/reviews/${r.id}/retry`, {})); return state('9108', 'ready'); }); const v = await video(9108); check(v.status === 'ready_for_delivery', v.status); await said(MGR, 'جاهز للتسليم: المشروع 9108'); await sleep(1500); check(texts(MGR).filter(t => t.startsWith('جاهز للتسليم: المشروع 9108')).length === 1, 'announced twice'); return 'finished once after the restart';
});
await test('J14', 'Sacrifice with the same number as a well', 'Its own steps, own approval, and the video goes to the sacrifice', async () => {
  st.plaque['9101'] = { name: 'أضحية بنفس الرقم' }; await send(e1.text('ذبيحة 9101'), e1.video(clip('arrival', 's9101')), e1.video(clip('opening', 's9101'))); await state('9101', 'final_review', 'sacrifices'); ok(await manager('POST', '/api/projects/sacrifices/9101/approve_video', {})); await state('9101', 'ready', 'sacrifices'); check((await video(9101, 'sacrifice')).status === 'ready_for_delivery', 'video'); check((await get('9101')).status === 'delivered', 'the well changed'); return 'kept apart from well 9101';
});
await test('J15', 'Upload page and staff', 'Files uploaded in the browser follow the same path', async () => {
  const { id } = ok(await manager('POST', '/api/uploads', { product: 'wells', projectId: '9109', location: 'https://www.google.com/maps/@23.9512,90.4,17z' })); for (const s of STAGES) ok(await manager('PUT', `/api/uploads/${id}/files?name=${s}.mp4`, fs.readFileSync(clip(s, '9109')))); ok(await manager('PUT', `/api/uploads/${id}/files?name=c.pdf&certificate=1`, fs.readFileSync(pdf(path.join(WORK, 'media/9109.pdf'), 9109)))); ok(await manager('POST', `/api/uploads/${id}/finish`, {})); await state('9109', 'ready'); check((await video(9109)).status === 'ready_for_delivery', 'video'); return '9 videos and a certificate through nginx';
});
await test('J16', 'Order removed from HAYAH', 'Untouched orders disappear, media of a worked-on order is kept', async () => {
  const del = n => py('-c', `from sqlalchemy import select; from app.db import SessionLocal; from app.models import Project; s=SessionLocal(); p=s.scalar(select(Project).where(Project.well_id==${n})); p.merged_into_id=s.scalar(select(Project.id).where(Project.well_id==9101)); p.well_id=${n}+500000; s.commit()`); const kept = (await get('9109')).files.length; del(9110); del(9109); await sync(); check(!(await get('9110')), 'empty order still listed'); check(!(await get('9109')), 'number not released'); const r = ok(await manager('GET', '/api/reviews')).find(x => x.kind === 'order_missing'); check(r && (await get(r.projectId)).files.length === kept, 'media lost'); return r.message;
});

const pass = results.filter(r => r.pass).length; console.log(`\n${pass}/${results.length} passed. Emulator errors: ${[...new Set(st.errors)].join(' ; ') || 'none'}`);
fs.writeFileSync(path.join(WORK, `joined-${N8N ? 'n8n' : 'direct'}.json`), JSON.stringify({ at: new Date().toISOString(), driver: N8N ? 'n8n' : 'direct', results }, null, 2));
if (process.env.KEEP) { console.log(`Still running at ${site}`); await new Promise(() => {}); }
stopDriver = true; await driver; for (const p of [core, api, worker, web]) { p.kill('SIGTERM'); await p.done; } stop(); process.exit(pass === results.length ? 0 : 1);
