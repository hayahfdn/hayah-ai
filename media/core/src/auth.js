import crypto from 'node:crypto';
import { all, get, run, insert, update, audit } from './db.js';
import { linked, readTicket, person } from './hayah.js';
import { HttpError, now, uid } from './util.js';

const ROLES = ['viewer', 'staff', 'manager', 'admin'], tries = new Map();
const digest = t => crypto.createHash('sha256').update(t).digest('hex');
const hashPass = (p, salt = crypto.randomBytes(16)) => `${salt.toString('hex')}:${crypto.scryptSync(p, salt, 32, { N: 32768, maxmem: 64 * 1024 * 1024 }).toString('hex')}`;
const check = (p, stored) => { const [s, h] = stored.split(':'); return crypto.timingSafeEqual(Buffer.from(hashPass(p, Buffer.from(s, 'hex')).split(':')[1], 'hex'), Buffer.from(h, 'hex')); };
const DUMMY = hashPass(crypto.randomBytes(16).toString('hex'));

export function login(username, password) {
  if (linked()) throw new HttpError(403, 'ادخل من نظام حياة');
  const k = username.toLowerCase().slice(0, 100), t = tries.get(k); if (t && t.n >= 8 && t.until > Date.now()) throw new HttpError(429, 'محاولات كثيرة. حاول بعد 15 دقيقة.');
  const u = get('SELECT * FROM users WHERE username=? AND active=1', k), ok = check(password.slice(0, 200), u?.pass ?? DUMMY) && u;
  if (!ok) { if (tries.size > 5000) tries.clear(); tries.set(k, { n: (t && t.until > Date.now() ? t.n : 0) + 1, until: Date.now() + 15 * 60000 }); audit({ workflow: 'sign-in', action: 'failed sign-in', result: 'rejected', actor: k }); throw new HttpError(401, 'اسم المستخدم أو كلمة المرور غير صحيحة'); }
  tries.delete(k); const token = crypto.randomBytes(32).toString('base64url'); run('DELETE FROM sessions WHERE expires_at<?', now());
  insert('sessions', { token: digest(token), user_id: u.id, expires_at: new Date(Date.now() + 12 * 3600e3).toISOString() }); audit({ workflow: 'sign-in', action: 'signed in', actor: u.name }); return { token, name: u.name, role: u.role };
}
const tokenOf = req => /(?:^|;\s*)hayah=([\w-]+)/.exec(req.headers.cookie ?? '')?.[1] ?? '';
/** Opens a session for someone who is signed in to HAYAH. */
export async function enter(ticket) {
  let t; try { t = readTicket(ticket); } catch (e) { throw new HttpError(401, e.message); }
  const u = await person(t.id, t.tv).catch(e => { throw new HttpError(e.status === 403 ? 403 : 503, e.status === 403 ? 'ليست لديك صلاحية' : 'تعذر الاتصال بنظام حياة'); }), id = `hy_${u.id}`;
  run("INSERT INTO users(id,username,name,role,pass,created_at) VALUES(?,?,?,?,'',?) ON CONFLICT(id) DO UPDATE SET name=excluded.name, role=excluded.role, active=1", id, `hayah:${u.id}`, u.name, u.role, now());
  const token = crypto.randomBytes(32).toString('base64url'); run('DELETE FROM sessions WHERE expires_at<?', now());
  insert('sessions', { token: digest(token), user_id: id, expires_at: new Date(Date.now() + 12 * 3600e3).toISOString(), tv: t.tv, checked_at: now() }); audit({ workflow: 'sign-in', action: 'signed in from HAYAH', actor: u.name }); return token;
}
export async function session(req) {
  const token = digest(tokenOf(req)), find = () => get('SELECT u.id, u.name, u.role, s.tv, s.checked_at FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=? AND s.expires_at>? AND u.active=1', token, now()), s = find();
  if (!s || !linked()) return s;
  if (!s.id.startsWith('hy_')) return null;
  if (Date.now() - Date.parse(s.checked_at) > 5 * 60000) {      // still allowed? Blocking someone in HAYAH works here within five minutes
    try { const u = await person(Number(s.id.slice(3)), s.tv); update('users', { name: u.name, role: u.role }, { id: s.id }); update('sessions', { checked_at: now() }, { token }); }
    catch (e) { if (e.status === 403) { run('DELETE FROM sessions WHERE user_id=?', s.id); return null; } throw new HttpError(503, 'تعذر الاتصال بنظام حياة'); }
    return find();
  }
  return s;
}
export const logout = req => run('DELETE FROM sessions WHERE token=?', digest(tokenOf(req)));
export const users = () => all('SELECT id, username, name, role, active FROM users ORDER BY name');
/** Creates or changes a user. Changing a password or role signs the person out everywhere. */
export function setUser(b, by) {
  const username = String(b.username ?? '').trim().toLowerCase(), name = String(b.name ?? '').trim() || username, old = get('SELECT * FROM users WHERE username=?', username);
  if (!/^[a-z0-9._-]{3,40}$/.test(username) || !ROLES.includes(b.role)) throw new HttpError(400, 'اسم المستخدم أو الصلاحية غير صحيحة');
  if ((!old || b.password) && String(b.password ?? '').length < 10) throw new HttpError(400, 'كلمة المرور يجب ألا تقل عن 10 أحرف');
  const active = b.active === false ? 0 : 1; if (old && old.id === by?.id && (!active || b.role !== 'admin')) throw new HttpError(400, 'لا يمكنك إزالة صلاحيتك بنفسك');
  if (old) { update('users', { name, role: b.role, active, ...(b.password ? { pass: hashPass(b.password) } : {}) }, { id: old.id }); run('DELETE FROM sessions WHERE user_id=? AND user_id<>?', old.id, by?.id ?? ''); }
  else insert('users', { id: uid('us_'), username, name, role: b.role, pass: hashPass(b.password), active, created_at: now() });
  audit({ workflow: 'settings', action: `user ${username} saved as ${b.role}`, actor: by?.name ?? 'command line' });
}
