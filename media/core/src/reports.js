// Numbers for the dashboard. Everything is calculated from stored records.
import { config } from './config.js';
import { all, get } from './db.js';
import { STATUS_AR } from './projects.js';
import { queue } from './notify.js';
import { localTime, now } from './util.js';

export const GROUPS = { received: ['received', 'inspecting', 'incomplete', 'review', 'rejected', 'approved', 'editing', 'final_review', 'blocked', 'ready', 'delivering'], inspection: ['received', 'inspecting', 'review'], incomplete: ['incomplete', 'rejected'], waiting_edit: ['approved'], editing: ['editing', 'final_review'], blocked: ['blocked'], ready: ['ready', 'delivering'], delivered: ['delivered'], new: ['new'], manual: ['manual'] };
const hoursAgo = h => new Date(Date.now() - h * 3600e3).toISOString();
const overdueSql = () => { const o = config().overdue; return [`((status NOT IN ('new','manual','ready','delivering','delivered') AND received_at < ?) OR (status='ready' AND ready_at < ?))`, [hoursAgo(o.receivedToReadyHours), hoursAgo(o.readyToDeliveredHours)]]; };

export function where(q) {
  const w = ['1=1'], a = [], add = (s, ...v) => { w.push(s); a.push(...v); };
  if (q.product) add('product=?', q.product); if (q.country) add('country=?', q.country); if (q.employee) add('employee=?', q.employee);
  if (q.id) add('(project_id=? OR customer LIKE ?)', q.id, `%${q.id}%`);
  if (q.status === 'overdue') { const [s, v] = overdueSql(); add(s, ...v); } else if (GROUPS[q.status]) add(`status IN (${GROUPS[q.status].map(() => '?').join(',')})`, ...GROUPS[q.status]);
  const field = { ordered: 'ordered_at', ready: 'ready_at', delivered: 'delivered_at' }[q.dateField] ?? 'received_at';
  if (/^\d{4}-\d\d-\d\d$/.test(q.from ?? '')) add(`${field} >= ?`, q.from); if (/^\d{4}-\d\d-\d\d$/.test(q.to ?? '')) add(`${field} < ?`, new Date(Date.parse(q.to) + 864e5).toISOString().slice(0, 10));
  return [w.join(' AND '), a];
}
export function summary(q) {
  const [w, a] = where({ ...q, status: '' }), one = (s, v = []) => get(`SELECT count(*) n FROM projects WHERE ${w} AND ${s}`, ...a, ...v).n, by = Object.fromEntries(all(`SELECT status, count(*) n FROM projects WHERE ${w} GROUP BY status`, ...a).map(r => [r.status, r.n]));
  const [os, ov] = overdueSql(), sum = g => GROUPS[g].reduce((s, x) => s + (by[x] ?? 0), 0);
  const avg = (from, to, extra = '1=1') => { const r = get(`SELECT avg((julianday(${to})-julianday(${from}))*24) h, count(*) n FROM projects WHERE ${w} AND ${from} IS NOT NULL AND ${to} IS NOT NULL AND ${to}>=${from} AND ${extra}`, ...a); return { hours: r.h, n: r.n }; };
  return {
    totals: { total: one('1=1'), new: sum('new'), received: one('received_at IS NOT NULL'), inspection: sum('inspection'), incomplete: sum('incomplete'), waiting_edit: sum('waiting_edit'), editing: sum('editing'), blocked: sum('blocked'), ready: sum('ready'), delivered: sum('delivered'), manual: sum('manual'), overdue: one(os, ov) },
    averages: { approval: avg('received_at', 'approved_at'), editing: avg('edit_started_at', 'edited_at'), delivery: avg('ready_at', 'delivered_at'), total: avg('received_at', 'delivered_at', 'legacy=0') },
    months: all(`SELECT substr(delivered_at,1,7) month, product, count(*) n FROM projects WHERE ${w} AND delivered_at IS NOT NULL GROUP BY 1,2 ORDER BY 1`, ...a),
    delays: all(`SELECT status, count(*) n FROM projects WHERE ${w} AND ${os} GROUP BY status ORDER BY n DESC`, ...a, ...ov).map(r => ({ ...r, label: STATUS_AR[r.status] })),
    filters: { countries: all("SELECT DISTINCT country v FROM projects WHERE country<>'' ORDER BY 1").map(r => r.v), employees: all("SELECT DISTINCT employee v FROM projects WHERE employee IS NOT NULL ORDER BY 1").map(r => r.v) },
    openReviews: get("SELECT count(*) n FROM reviews WHERE status='open'").n,
  };
}
/** One message a day to managers with the overdue projects. */
export function overdueNotice() {
  const [s, v] = overdueSql(), today = localTime(now(), config().business.timezone).slice(0, 10); let sent = 0;
  for (const [k, p] of Object.entries(config().products)) {
    const list = all(`SELECT project_id, status FROM projects WHERE product=? AND ${s} ORDER BY received_at LIMIT 200`, k, ...v); if (!list.length) continue;
    for (const m of p.notify.managers) { queue(m, `overdue:${k}:${today}`, { text: `مشاريع متأخرة (${p.name}): ${list.length}\n${list.slice(0, 30).map(x => `${x.project_id} ${STATUS_AR[x.status]}`).join('\n')}` }); sent++; }
  }
  return { sent };
}
