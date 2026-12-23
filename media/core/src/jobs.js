// Durable work queue. Every step survives restarts, runs once at a time per project, and is retried on temporary failures.
import { config } from './config.js';
import { all, get, run, insert, update, audit, openReview } from './db.js';
import { now, uid, PermanentError } from './util.js';
import { managers } from './notify.js';

export const WORKFLOW = { validate: 'WF-03', gps: 'WF-04', duplicate: 'WF-05', inspect: 'WF-06', archive: 'WF-07', plan: 'WF-08', render: 'WF-09', qc: 'WF-10', publish: 'WF-11', deliver: 'WF-12' };
const HEAVY = ['inspect', 'render', 'qc', 'publish'];     // at most one of each at a time
const steps = {}; export const define = (name, fn) => { steps[name] = fn; };

export function enqueue(step, product, projectId, payload = {}) {
  const n = insert('jobs', { id: uid('jb_'), step, product, project_id: projectId, payload, run_after: now(), created_at: now() }, true);
  if (n) wake(); return n;
}
const soon = minutes => new Date(Date.now() + minutes * 60000).toISOString();
let timer;
/** Tells n8n there is work, so it does not wait for the next minute. The schedule still covers a missed call. */
export function wake() {
  if (timer || !process.env.N8N_WAKE_URL) return;
  timer = setTimeout(() => { timer = null; fetch(process.env.N8N_WAKE_URL, { method: 'POST', headers: { authorization: `Bearer ${process.env.INTERNAL_TOKEN}` }, signal: AbortSignal.timeout(5000) }).catch(() => {}); }, 300); timer.unref?.();
}
export function claim(limit = 10) {
  recover();
  const busy = new Set(all("SELECT step FROM jobs WHERE status='running'").map(j => j.step)), out = [];
  for (const j of all("SELECT * FROM jobs j WHERE status='pending' AND run_after<=? AND NOT EXISTS(SELECT 1 FROM jobs r WHERE r.status='running' AND r.product=j.product AND r.project_id=j.project_id) ORDER BY created_at, rowid", now())) {
    if (out.length >= limit) break;
    if (HEAVY.includes(j.step) && busy.has(j.step) || out.some(o => o.product === j.product && o.projectId === j.project_id)) continue;
    busy.add(j.step);
    update('jobs', { status: 'running', attempts: j.attempts + 1, lease_until: soon(3) }, { id: j.id });   // a short lease until the work really starts
    out.push({ jobId: j.id, step: j.step, workflow: WORKFLOW[j.step], product: j.product, projectId: j.project_id, attempt: j.attempts + 1 });
  }
  return out;
}
const active = new Set();
/** Work whose worker disappeared goes back to the queue. */
export function recover(all_ = false) {
  for (const j of all(`SELECT * FROM jobs WHERE status='running' ${all_ ? '' : 'AND lease_until<?'}`, ...(all_ ? [] : [now()]))) if (!active.has(j.id)) fail(j, new Error('انقطع التنفيذ قبل أن يكتمل'));
}
function fail(j, e) {
  const max = config().jobs.maxAttempts, final = e instanceof PermanentError || j.attempts >= max;
  update('jobs', { status: final ? 'failed' : 'pending', error: e.message, run_after: new Date(Date.now() + Math.min(30000 * 4 ** (j.attempts - 1), 3600e3) * Number(process.env.RETRY_SCALE || 1)).toISOString(), lease_until: null, finished_at: final ? now() : null }, { id: j.id });
  audit({ product: j.product, projectId: j.project_id, workflow: WORKFLOW[j.step], action: `${j.step} attempt ${j.attempts}`, result: 'error', error: e.message });
  if (final) { openReview('job_failed', { product: j.product, projectId: j.project_id, key: j.step, jobId: j.id, step: j.step, message: `توقفت خطوة ${j.step}: ${e.message}` }); managers(j.product === 'any' ? null : j.product, `job-failed:${j.id}:${j.attempts}`, `توقف العمل على المشروع ${j.project_id} في خطوة ${WORKFLOW[j.step]}. راجع لوحة التحكم.`); }
  return { outcome: final ? 'failed' : 'retry', error: e.message };
}
export async function execute(jobId) {
  const j = get('SELECT * FROM jobs WHERE id=?', jobId); if (!j) throw new PermanentError('Unknown job');
  if (j.status !== 'running') return { outcome: j.status, note: 'not claimed' };
  if (active.has(j.id)) return { outcome: 'running' };
  active.add(j.id); update('jobs', { lease_until: soon(config().jobs.leaseMinutes) }, { id: j.id });
  const base = { jobId, step: j.step, product: j.product, projectId: j.project_id };
  try {
    const r = await steps[j.step]({ product: j.product, id: j.project_id, ...JSON.parse(j.payload || '{}') }) ?? {};
    update('jobs', { status: 'done', finished_at: now(), lease_until: null, error: null }, { id: j.id });
    audit({ product: r.product ?? j.product, projectId: j.project_id, workflow: WORKFLOW[j.step], action: r.action ?? j.step, result: r.outcome ?? 'ok', actor: r.actor ?? 'system' });
    if (r.next) enqueue(r.next, r.product ?? j.product, j.project_id, r.payload); else wake();
    return { ...base, outcome: r.outcome ?? 'ok', next: r.next ?? null, action: r.action ?? '' };
  } catch (e) { return { ...base, ...fail(j, e) }; } finally { active.delete(j.id); }
}
export const retry = id => run("UPDATE OR IGNORE jobs SET status='pending', attempts=0, run_after=?, error=NULL, finished_at=NULL WHERE id=? AND status='failed'", now(), id).changes;
