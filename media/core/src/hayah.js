// Link to the HAYAH system. When HAYAH_URL is set, that system is the source of truth for orders, people, the Claude key
// and its monthly limit, finished videos and delivery. Without it, this service works on its own with a Google Sheet.
import crypto from 'node:crypto';
import fs from 'node:fs';
import { config } from './config.js';
import { all, get, run, tx, audit, openReview, closeReviews, project, setProject, insert } from './db.js';
import { request, now, localTime, exclusive, canonicalId, PermanentError } from './util.js';

const BASE = () => process.env.HAYAH_URL || '', TOKEN = () => process.env.INTERNAL_TOKEN;
export const linked = () => Boolean(BASE());
async function call(method, path, { json, body, label = 'HAYAH system', ...opt } = {}) {
  const r = await request(`${BASE()}/internal/media${path}`, { method, label, idempotent: true, ...opt, headers: { authorization: `Bearer ${TOKEN()}`, ...(json ? { 'content-type': 'application/json' } : {}) }, body: json ? JSON.stringify(json) : body });
  return r.json();
}

// ---- People ----
const used = new Map();
/** Checks the one-minute pass made by the HAYAH system. Each pass works once. */
export function readTicket(ticket) {
  const [h, p, s] = String(ticket).split('.'), bad = () => { throw Object.assign(new Error('انتهت صلاحية الدخول. افتح الصفحة من نظام حياة.'), { ticket: true }); };
  if (!h || !p || !s) bad();
  const sig = crypto.createHmac('sha256', TOKEN()).update(`${h}.${p}`).digest(), given = Buffer.from(s, 'base64url');
  if (given.length !== sig.length || !crypto.timingSafeEqual(given, sig)) bad();
  let c, head; try { c = JSON.parse(Buffer.from(p, 'base64url')); head = JSON.parse(Buffer.from(h, 'base64url')); } catch { bad(); }
  const t = Date.now() / 1000; for (const [k, exp] of used) if (exp < t) used.delete(k);
  if (head.alg !== 'HS256' || c.purpose !== 'media_studio' || !(c.exp > t) || !c.jti || used.has(c.jti)) bad();
  used.set(c.jti, c.exp); return { id: Number(c.sub), tv: Number(c.tv) };
}
export const person = (id, tv) => call('GET', `/people/${id}?tv=${tv}`, { retries: 1, timeout: 8000 });

// ---- Orders ----
const row = o => ({ product: o.product, tab: 'HAYAH', row: 0, id: canonicalId(o.number), hayahId: o.order_id, customer: o.customer, contractor: o.contractor, phone: o.phone, country: COUNTRY[o.country] ?? o.country, ordered: o.ordered, delivery: o.delivery, delivered: o.delivered, hasVideo: o.has_video });
const COUNTRY = { Pakistan: 'باكستان', Nepal: 'نيبال', India: 'الهند', Bangladesh: 'بنغلاديش', Tanzania: 'تنزانيا', Kenya: 'كينيا', 'Sri Lanka': 'سريلانكا', Chad: 'تشاد', Uganda: 'أوغندا', Niger: 'النيجر', Malawi: 'مالاوي', Yemen: 'اليمن', Somalia: 'الصومال', Sudan: 'السودان' };
const LINKED = ['wells', 'sacrifices'];

export async function findOrder(id, product) {
  const out = [];
  for (const p of product ? [product] : LINKED) if (LINKED.includes(p) && config().products[p].enabled) out.push(...(await call('GET', `/orders/${p}?number=${Number(canonicalId(id))}`)).map(row));
  // The number may have moved to another order since the last read. Then the whole list is read again first.
  if (out.some(o => { const known = project(o.product, o.id); return known?.hayah_id ? known.hayah_id !== o.hayahId : get('SELECT 1 x FROM projects WHERE product=? AND hayah_id=? AND project_id<>?', o.product, o.hayahId, o.id); })) await syncOrders();
  return out;
}

const NUMBERED = ['files', 'jobs', 'reviews', 'audit', 'submissions'];
/** Orders keep their identity when HAYAH gives them another number. Numbers can also swap, so all move out first. */
function renumber(product, moves) {
  if (moves.some(m => get("SELECT 1 x FROM jobs WHERE product=? AND project_id IN (?,?) AND status='running'", product, m.from, m.to))) throw new Error('A project whose number changed is being worked on. It will be tried again');
  tx(() => {
    const move = (from, to) => { run('UPDATE projects SET project_id=?, updated_at=? WHERE product=? AND project_id=?', to, now(), product, from); for (const t of NUMBERED) run(`UPDATE ${t} SET project_id=? WHERE product=? AND project_id=?`, to, product, from); };
    for (const m of moves) move(m.from, `~${m.hayahId}`);
    for (const m of moves) {
      const blank = project(product, m.to); if (blank) { if (blank.hayah_id && blank.hayah_id !== m.hayahId) throw new Error(`Number ${m.to} is still in use`); move(m.to, `~old-${m.to}-${Date.now()}`); }
      move(`~${m.hayahId}`, m.to);
      if (m.gone) { run('UPDATE projects SET hayah_id=NULL WHERE product=? AND project_id=?', product, m.to); openReview('order_missing', { product, projectId: m.to, message: `المشروع ${m.from} لم يعد موجوداً في نظام حياة. مواده محفوظة هنا.` }); continue; }
      const p = project(product, m.to), active = p.received_at && !p.legacy;
      audit({ product, projectId: m.to, workflow: 'WF-13', action: `number changed from ${m.from} to ${m.to}` });
      if (active) openReview('number_changed', { product, projectId: m.to, key: m.from, message: `تغير رقم المشروع من ${m.from} إلى ${m.to} في نظام حياة. الرقم على اللوحة وفي الفيديو يحتاج مراجعة.` });
    }
  });
}

/** Reads every order, follows number changes, and takes over deliveries that managers approved or rejected. */
export const syncOrders = () => exclusive('import', async () => {
  let n = 0;
  for (const product of LINKED) {
    if (!config().products[product].enabled) continue;
    const list = []; for (let after = 0; ;) { const page = await call('GET', `/orders/${product}?after=${after}&limit=1000`); list.push(...page.map(row)); if (page.length < 1000) break; after = page.at(-1).order_id; }
    const now_ = new Map(all('SELECT hayah_id, project_id FROM projects WHERE product=? AND hayah_id IS NOT NULL', product).map(p => [p.hayah_id, p.project_id]));
    const moves = list.filter(o => now_.has(o.hayahId) && now_.get(o.hayahId) !== o.id).map(o => ({ hayahId: o.hayahId, from: now_.get(o.hayahId), to: o.id }));
    // An order that left HAYAH gives its number back, but its media stays.
    const present = new Set(list.map(o => o.hayahId));
    for (const [hid, id] of now_) if (!present.has(hid)) {
      if (!project(product, id).received_at) { run('DELETE FROM projects WHERE product=? AND hayah_id=?', product, hid); continue; }
      moves.push({ hayahId: hid, from: id, to: `${id}-محذوف-${hid}`, gone: true });
    }
    if (moves.length) renumber(product, moves);
    for (const o of list) { saveOrder(o); follow(o); }
    n += list.length;
  }
  return { projects: n, duplicates: 0 };
});
export function saveOrder(o) {
  const base = { hayah_id: o.hayahId, customer: o.customer, phone: o.phone, country: o.country, contractor: o.contractor, ordered_at: o.ordered }, old = project(o.product, o.id);
  if (old) { if (Object.entries(base).some(([k, v]) => (old[k] ?? null) !== (v ?? null))) setProject(o.product, o.id, base); return; }
  const done = o.delivery === 'delivered', by = done || o.hasVideo;
  insert('projects', { product: o.product, project_id: o.id, ...base, delivered_at: o.delivered, legacy: Number(by), status: done ? 'delivered' : by ? 'manual' : 'new', delivery_status: done ? 'Delivered' : 'Pending', updated_at: now() }, true);
}
function follow(o) {
  const p = project(o.product, o.id), log = action => audit({ product: o.product, projectId: o.id, workflow: 'WF-12', action, actor: 'HAYAH' });
  if (o.delivery === 'delivered' && p.status !== 'delivered') {
    if (!['delivering', 'ready'].includes(p.status) && p.received_at && !p.legacy) return;       // still being edited: people decide
    setProject(o.product, o.id, { status: 'delivered', delivered_at: p.delivered_at ?? o.delivered ?? now(), delivery_status: 'تم التسليم' }); closeReviews('delivery_problem', o.product, o.id, 'HAYAH', 'delivered'); log('delivery approved in HAYAH');
  } else if (o.delivery === 'rejected' && p.status === 'delivering') {
    setProject(o.product, o.id, { status: 'ready', delivered_at: null, delivery_status: 'جاهز للتسليم' }); openReview('delivery_problem', { product: o.product, projectId: o.id, key: 'rejected', message: `رفض المدير تأكيد تسليم المشروع ${o.id}.` }); log('delivery rejected in HAYAH');
  }
}

// ---- Progress, finished video, delivery ----
const idOf = (product, id) => project(product, id)?.hayah_id ?? (() => { throw new PermanentError(`المشروع ${id} غير مرتبط بنظام حياة`); })();
/** Adds one line to the order's timeline in HAYAH. The key makes repeats harmless. */
export const progress = async (product, id, key, summary, extra = {}) => linked() ? call('POST', `/orders/${product}/${idOf(product, id)}/progress`, { json: { key: `${product}:${idOf(product, id)}:${key}`.slice(0, 140), summary, ...extra } }) : null;
export async function sendVideo(product, id, file, sha, by) {
  const url = `/orders/${product}/${idOf(product, id)}/final-video?sha256=${sha}&approved_by=${encodeURIComponent(by.slice(0, 150))}`;
  try { await call('PUT', url, { body: await fs.openAsBlob(file), timeout: 900000, label: 'HAYAH final video' }); }
  catch (e) { if (e.status === 409) throw new PermanentError(`لم يُستبدل الفيديو في نظام حياة: للمشروع ${id} فيديو نهائي رفعه موظف، أو تم إرسال فيديو سابق للعميل، أو الملف نفسه محفوظ لمشروع آخر`); throw e; }
  return { url: `${process.env.PUBLIC_URL || ''}/videos/${product === 'wells' ? 'well' : 'sacrifice'}/${id}` };
}
export const sendDelivery = (product, id, { at, ref, by, sender }) => call('POST', `/orders/${product}/${idOf(product, id)}/delivery`, { json: { at, day: localTime(at, config().business.timezone).slice(0, 10), ref, sender: by, phone: sender ?? null } });

// ---- Claude: one key and one monthly limit for the whole system ----
export async function aiKey() {
  const a = await call('GET', '/ai');
  if (!a.key) throw new PermanentError({ off: 'الذكاء الاصطناعي متوقف في إعدادات نظام حياة', limit: 'انتهى حد الإنفاق الشهري للذكاء الاصطناعي في نظام حياة', no_key: 'مفتاح Claude غير موجود في إعدادات نظام حياة' }[a.reason] ?? 'Claude is not available');
  return a.key;
}
export const aiReady = async () => { const a = await call('GET', '/ai', { retries: 0, timeout: 5000 }); return Boolean(a.key); };
export const aiUsed = u => call('POST', '/ai/usage', { json: u, idempotent: false }).catch(e => audit({ workflow: 'WF-06', action: 'AI cost was not recorded in HAYAH', result: 'error', error: e.message }));
