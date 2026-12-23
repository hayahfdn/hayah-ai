// Turns WhatsApp messages and upload-page entries into submissions, then hands complete ones to the pipeline.
import fs from 'node:fs';
import path from 'node:path';
import { config, productConfig } from './config.js';
import { DATA, all, get, run, insert, update, tx, audit, openReview } from './db.js';
import { whatsapp } from './whatsapp.js';
import { findCoords, findProjectIds, validCoords, latinDigits, now, uid, PermanentError, request, exclusive } from './util.js';
import { probe, sha256 } from './media.js';
import { queue, managers, messageStatus } from './notify.js';
import { enqueue, wake } from './jobs.js';
import { findInSheet } from './projects.js';

const MIME_EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'video/mp4': 'mp4', 'video/3gpp': '3gp', 'video/quicktime': 'mov', 'application/pdf': 'pdf' };
export const mediaDir = id => { const d = path.join(DATA, 'media', id); fs.mkdirSync(d, { recursive: true }); return d; };
const enabled = () => Object.entries(config().products).filter(([, p]) => p.enabled);

/** Stores a webhook. The message id is the primary key, so a repeated webhook changes nothing. */
export function receive(payload) {
  const { messages, statuses } = whatsapp().parse(payload); let added = 0;
  for (const s of statuses) messageStatus(s);
  for (const m of messages) {
    const n = insert('events', { id: m.id, provider: config().whatsapp.provider, channel: m.group, sender: m.sender, sender_name: m.name, sent_at: m.sentAt, type: m.media?.type ?? (m.location ? 'location' : m.choice ? 'choice' : 'text'), body: m, created_at: now() }, true);
    added += n; if (!n) audit({ workflow: 'WF-01', action: 'duplicate message ignored', result: 'skipped', actor: m.sender, eventId: undefined });
  }
  return { received: messages.length, added, duplicates: messages.length - added };
}

/** Handles stored messages in order. One bad message never blocks the others and is never lost. */
export const processEvents = () => exclusive('events', async () => {
  const done = [];
  for (const e of all("SELECT * FROM events WHERE status='new' OR (status='retry' AND attempts<6) ORDER BY sent_at, rowid LIMIT 200")) {
    try { const r = await handle(e, JSON.parse(e.body)); update('events', { status: r === 'unknown sender' ? 'held' : 'done', error: null }, { id: e.id }); done.push({ id: e.id, result: r }); }
    catch (err) {
      const final = err instanceof PermanentError || e.attempts + 1 >= 6; update('events', { status: final ? 'failed' : 'retry', attempts: e.attempts + 1, error: err.message }, { id: e.id });
      audit({ workflow: 'WF-02', action: 'process message', result: 'error', error: err.message, actor: e.sender_name || e.sender });
      if (final) { openReview('failed_message', { key: e.id, eventId: e.id, message: `تعذرت معالجة رسالة من ${e.sender_name || e.sender}: ${err.message}` }); managers(null, `event-failed:${e.id}`, `تعذرت معالجة رسالة من ${e.sender_name || e.sender}. راجع لوحة التحكم.`); }
      done.push({ id: e.id, error: err.message });
    }
  }
  return done;
});

function channelOf(group) {
  if (!group) return {};
  for (const [k, p] of Object.entries(config().products)) for (const purpose of ['intake', 'ready', 'delivered']) if (p.groupIds[purpose] === group) return { product: k, purpose };
  return { unknown: true };
}
async function handle(e, m) {
  const c = config(), ch = channelOf(e.channel); if (ch.unknown || ch.purpose === 'ready') return 'ignored group';
  const emp = get('SELECT * FROM employees WHERE phone=? AND active=1', e.sender);
  if (!emp) {
    openReview('unknown_sender', { key: e.sender, message: `رسالة من رقم غير مسجل: ${e.sender_name || ''} ${e.sender}`, phone: e.sender, name: e.sender_name });
    audit({ workflow: 'WF-02', action: 'message from unregistered number held', result: 'rejected', actor: e.sender }); return 'unknown sender';
  }
  run('UPDATE employees SET last_inbound=max(coalesce(last_inbound,?),?) WHERE phone=?', e.sent_at, e.sent_at, e.sender);
  const text = latinDigits(m.text).trim(), low = text.toLowerCase(), allowed = JSON.parse(emp.products);
  if (m.error) { queue(e.sender, `media-error:${e.id}`, { text: `لم يصل الملف (${m.error}). إذا كان حجمه كبيراً استخدم صفحة الرفع${c.business.publicUrl ? ': ' + c.business.publicUrl + '/#upload' : '.'}` }); throw new PermanentError(`WhatsApp could not deliver the file: ${m.error}`); }

  if (m.choice) {
    const [act, product, id] = m.choice.split(':');
    if (act === 'deliver' && c.products[product]) return delivery({ id, product, e, emp, m });
    if (act === 'intake' && c.products[product]) { attach(e, { projectId: id, product }); return 'intake chosen'; }
    return 'unknown choice';
  }
  const word = ch.product ?? enabled().find(([, p]) => p.words.some(w => low.includes(w.toLowerCase())))?.[0];
  const product = word ?? (allowed.length === 1 ? allowed[0] : null);
  if (word && allowed.length && !allowed.includes(word)) throw new PermanentError('Employee is not assigned to this product');
  const ids = findProjectIds(m.text, product ? productConfig(product).idPattern : [...new Set(enabled().map(([, p]) => p.idPattern))].join('|'));
  const isDelivery = ch.purpose === 'delivered' || (!m.media && !m.location && c.intake.deliveredWords.some(w => low.includes(w.toLowerCase())));
  if (isDelivery) {
    if (ids.length !== 1) {
      openReview('delivery_problem', { key: e.id, product, message: ids.length ? `رسالة تسليم فيها أكثر من رقم: ${ids.join('، ')}` : 'رسالة تسليم بدون رقم مشروع', eventId: e.id, text });
      queue(e.sender, `delivery-id:${e.id}`, { text: 'لم أتعرف على رقم المشروع. أرسل رقم مشروع واحد مع عبارة «تم التسليم».' }); managers(product, `delivery-id:${e.id}`, `رسالة تسليم تحتاج مراجعة من ${emp.name}.`); return 'delivery without a single id';
    }
    return delivery({ id: ids[0], product, e, emp, m });
  }
  // A bare number for a project that is waiting for delivery could mean two things, so the employee is asked.
  if (!m.media && !ch.product && ids.length === 1 && text.replace(/\D/g, '') === ids[0] && !openSubmission(e)) {
    const ready = all("SELECT * FROM projects WHERE project_id=? AND status='ready'", ids[0]).filter(p => !product || p.product === product);
    if (ready.length === 1) { queue(e.sender, `ask:${e.id}`, { text: `المشروع ${ids[0]} جاهز للتسليم. ماذا تقصد؟`, buttons: [{ id: `deliver:${ready[0].product}:${ids[0]}`, title: 'تم التسليم' }, { id: `intake:${ready[0].product}:${ids[0]}`, title: 'مواد جديدة' }] }, 'choice'); return 'asked'; }
  }
  const coords = m.location && validCoords(m.location.lat, m.location.lng) ? m.location : await coordsFromText(m.text);
  const finished = c.intake.doneWords.some(w => low === w.toLowerCase());
  if (!m.media && !coords && !ids.length && !finished) return 'no project content';
  if (finished && !openSubmission(e)) return 'nothing open';
  if (ids.length > 1) { openReview('missing_id', { key: e.id, product, message: `أكثر من رقم في الرسالة: ${ids.join('، ')}`, eventId: e.id }); queue(e.sender, `many-ids:${e.id}`, { text: 'وجدت أكثر من رقم في الرسالة. أرسل رقم مشروع واحد فقط.' }); }
  const sub = attach(e, { projectId: ids.length === 1 ? ids[0] : null, product, coords });
  if (m.media) {
    if (m.media.type === 'audio') return 'audio ignored';
    if (!get('SELECT 1 x FROM files WHERE source_ref=?', e.id)) {
      const dest = path.join(mediaDir(sub.id), uid('f_') + '.' + (MIME_EXT[m.media.mime?.split(';')[0]] ?? 'bin'));
      await whatsapp().download(m.media.id, dest, c.intake.maxFileMb * 1e6);
      await registerFile({ submission: sub, file: dest, name: m.media.name || `${m.media.type}_${e.sent_at.slice(0, 19).replace(/[T:]/g, '-')}${path.extname(dest)}`, sourceRef: e.id, certificate: c.intake.certificateWords.some(w => low.includes(w.toLowerCase())) });
    }
  }
  if (finished) await close(sub.id);
  return 'attached';
}
async function coordsFromText(text) {
  const direct = findCoords(text); if (direct) return direct;
  const short = String(text).match(/https:\/\/(?:maps\.app\.goo\.gl|goo\.gl\/maps)\/[\w-]+/)?.[0]; if (!short) return null;
  const r = await request(short, { redirect: 'manual', okStatus: [301, 302, 303, 307, 308], label: 'Google Maps link' }); return findCoords(r.headers.get('location') ?? '');
}
const openSubmission = e => get("SELECT * FROM submissions WHERE status='open' AND sender=? AND channel=? ORDER BY rowid DESC", e.sender, e.channel ?? '');

/** Adds a message to the sender's open submission. A different Project ID starts a new one. */
function attach(e, { projectId, product, coords }) {
  return tx(() => {
    let s = openSubmission(e);
    if (s && projectId && s.project_id && s.project_id !== projectId) { update('submissions', { status: 'closing' }, { id: s.id }); s = null; }
    if (!s) { const id = uid('sb_'); insert('submissions', { id, product: product ?? null, project_id: projectId, sender: e.sender, sender_name: get('SELECT name FROM employees WHERE phone=?', e.sender)?.name ?? e.sender_name, channel: e.channel ?? '', source: 'whatsapp', message_ref: e.id, first_at: e.sent_at, last_at: e.sent_at, activity_at: now() }); s = get('SELECT * FROM submissions WHERE id=?', id); }
    update('submissions', { project_id: projectId ?? s.project_id, product: product ?? s.product, last_at: e.sent_at, activity_at: now(), ...(coords ? { lat: coords.lat, lng: coords.lng } : {}) }, { id: s.id });
    return get('SELECT * FROM submissions WHERE id=?', s.id);
  });
}
const head = async f => { const h = await fs.promises.open(f), b = Buffer.alloc(5); try { await h.read(b, 0, 5, 0); } finally { await h.close(); } return b.toString('latin1'); };
export async function registerFile({ submission, file, name, sourceRef = null, certificate = false }) {
  const hash = await sha256(file), size = fs.statSync(file).size, p = await probe(file), pdf = await head(file) === '%PDF-';
  const kind = certificate || pdf ? 'certificate' : p.ok ? p.type : /\.(jpe?g|png|webp|heic)$/i.test(file) ? 'photo' : 'video';
  if (certificate && !pdf && !(p.ok && p.type === 'photo')) throw new PermanentError('الشهادة يجب أن تكون PDF أو صورة');
  const mime = pdf ? 'application/pdf' : kind === 'video' ? 'video/mp4' : p.codec === 'png' ? 'image/png' : 'image/jpeg', id = uid('f_');
  const same = get('SELECT id FROM files WHERE submission_id=? AND sha256=?', submission.id, hash); if (same) { fs.rmSync(file, { force: true }); return same.id; }
  insert('files', { id, submission_id: submission.id, product: submission.product, project_id: null, kind, name: name.replace(/[\/\\\u0000-\u001f]/g, '_').slice(0, 150), mime, path: file, sha256: hash, size, source_ref: sourceRef, probe: p, created_at: now() }, true);
  return id;
}

let timer;
/** Closes submissions that went quiet or were finished, and sends them to validation or to manual review. */
export async function closeDue() {
  const limit = new Date(Date.now() - config().intake.quietMinutes * 60000).toISOString(), out = [];
  // While a message from the same person still waits for processing, the submission stays open.
  for (const s of all("SELECT * FROM submissions WHERE status='closing' OR (status='open' AND source='whatsapp' AND activity_at<=? AND NOT EXISTS(SELECT 1 FROM events e WHERE e.sender=submissions.sender AND e.status IN ('new','retry')))", limit)) out.push(await close(s.id));
  // n8n is called again at the moment the next submission has been quiet long enough.
  const next = get("SELECT min(activity_at) t FROM submissions WHERE status='open' AND source='whatsapp'").t; clearTimeout(timer);
  if (next) { timer = setTimeout(wake, Math.max(500, Date.parse(next) + config().intake.quietMinutes * 60000 - Date.now() + 100)); timer.unref(); }
  return out;
}
export async function close(id) {
  const s = get('SELECT * FROM submissions WHERE id=?', id); if (!['open', 'closing'].includes(s.status)) return { id, status: s.status };
  if (!s.project_id) {
    update('submissions', { status: 'needs_id' }, { id }); openReview('missing_id', { key: id, submissionId: id, product: s.product, message: `مواد من ${s.sender_name} بدون رقم مشروع` });
    queue(s.source === 'whatsapp' ? s.sender : null, `no-id:${id}`, { text: 'وصلت المواد لكن رقم المشروع غير موجود. أرسل رقم المشروع إلى المسؤول أو أعد الإرسال مع الرقم.' }); managers(s.product, `no-id:${id}`, `مواد من ${s.sender_name} بدون رقم مشروع. حدد الرقم من لوحة التحكم.`);
    audit({ product: s.product, workflow: 'WF-02', action: 'submission without Project ID', result: 'review', actor: s.sender_name }); return { id, status: 'needs_id' };
  }
  update('submissions', { status: 'closed' }, { id });
  enqueue('validate', s.product ?? 'any', s.project_id, { key: id, submissionId: id });
  audit({ product: s.product, projectId: s.project_id, workflow: 'WF-02', action: `submission closed (${get('SELECT count(*) n FROM files WHERE submission_id=?', id).n} files)`, actor: s.sender_name });
  return { id, status: 'closed', projectId: s.project_id };
}

// ---- Delivery confirmation ----
async function delivery({ id, product, e, emp, m }) {
  let found = all('SELECT * FROM projects WHERE project_id=?', id).filter(p => !product || p.product === product);
  if (found.length > 1) { const r = found.filter(p => p.status === 'ready'); if (r.length === 1) found = r; }
  const bad = (reason, message) => {
    openReview('delivery_problem', { key: `${id}:${reason}`, product: found[0]?.product ?? product, projectId: id, reason, message, eventId: e.id, sentAt: e.sent_at });
    queue(e.sender, `delivery:${e.id}`, { text: message }); managers(found[0]?.product ?? product, `delivery:${id}:${reason}`, `تأكيد تسليم يحتاج مراجعة. ${message} المرسل: ${emp.name}.`);
    audit({ product: found[0]?.product ?? product, projectId: id, workflow: 'WF-12', action: `delivery confirmation held: ${reason}`, result: 'review', actor: emp.name }); return reason;
  };
  if (!found.length) return bad('unknown', (await findInSheet(id, product).catch(() => [])).length ? `المشروع ${id} لم تصل مواده بعد.` : `رقم المشروع ${id} غير موجود.`);
  if (found.length > 1) return bad('ambiguous', `الرقم ${id} موجود في أكثر من منتج. اكتب نوع المشروع مع الرقم.`);
  const p = found[0];
  if (p.status === 'delivering') { queue(e.sender, `delivery:${e.id}`, { text: `تأكيد تسليم المشروع ${id} مسجل وينتظر اعتماد المدير.` }); return 'already waiting for approval'; }
  if (p.status === 'delivered') { audit({ product: p.product, projectId: id, workflow: 'WF-12', action: 'repeated delivery confirmation ignored', result: 'skipped', actor: emp.name }); queue(e.sender, `delivery:${e.id}`, { text: `المشروع ${id} مسجل من قبل أنه تم تسليمه.` }); return 'already delivered'; }
  if (p.status !== 'ready') return bad('not_ready', `المشروع ${id} ليس في حالة «جاهز للتسليم».`);
  if (m.forwarded) return bad('forwarded', `تأكيد تسليم المشروع ${id} رسالة محولة، وتاريخها الأصلي غير معروف.`);
  enqueue('deliver', p.product, id, { at: e.sent_at, ref: e.id, by: emp.name, sender: e.sender }); return 'delivery queued';
}

// ---- Upload page ----
export function startUpload({ product, projectId, coords, user }) {
  productConfig(product); const id = uid('sb_');
  insert('submissions', { id, product, project_id: projectId, sender: user.id, sender_name: user.name, channel: 'web', source: 'web', message_ref: `web:${id}`, status: 'open', lat: coords?.lat, lng: coords?.lng, first_at: now(), last_at: now(), activity_at: now() });
  return get('SELECT * FROM submissions WHERE id=?', id);
}
