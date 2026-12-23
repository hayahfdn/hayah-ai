// Decisions people make in the dashboard. Every one is recorded with the name of the person.
import { config, productConfig } from './config.js';
import { get, run, update, tx, audit, closeReviews, project, setProject, insert } from './db.js';
import { approve, setLocation, templateApproved, projectFiles } from './steps.js';
import { enqueue, retry, wake } from './jobs.js';
import { queue } from './notify.js';
import { canonicalId, now, findCoords, HttpError } from './util.js';

const bad = m => { throw new HttpError(400, m); };
const need = (product, id) => project(product, id) ?? bad('المشروع غير موجود');
const lastSender = (product, id) => get("SELECT sender FROM submissions WHERE product=? AND project_id=? AND source='whatsapp' ORDER BY rowid DESC", product, id)?.sender;

/** Project actions. Returns nothing, throws when the action does not fit the project's state. */
export function act(product, id, action, body, by) {
  const p = need(product, id), log = (a, result = 'ok') => audit({ product, projectId: id, workflow: 'dashboard', action: a, result, actor: by });
  if (get("SELECT 1 x FROM jobs WHERE product=? AND project_id=? AND status='running'", product, id) && !['note', 'approve_location'].includes(action)) throw new HttpError(409, 'النظام يعمل على المشروع الآن. حاول بعد قليل.');
  if (action === 'approve') {
    if (!['review', 'incomplete', 'rejected'].includes(p.status)) bad('المشروع ليس بانتظار الاعتماد');
    if (!projectFiles(product, id).length) bad('لا توجد مواد لهذا المشروع');
    approve(product, id, by); enqueue('archive', product, id); return log('media approved manually');
  }
  if (action === 'reject') {
    if (!['review', 'incomplete', 'received'].includes(p.status)) bad('لا يمكن رفض المشروع في هذه المرحلة');
    setProject(product, id, { status: 'rejected', inspection_status: 'Rejected' }); closeReviews('inspection', product, id, by, 'rejected');
    queue(lastSender(product, id), `rejected:${id}:${now()}`, { text: `لم تُعتمد مواد المشروع ${id}. ${String(body.note ?? '').slice(0, 500) || 'أعد إرسال المواد.'}` }); return log('media rejected', 'rejected');
  }
  if (action === 'reinspect') {
    if (['delivering', 'delivered'].includes(p.status)) bad('تم تسليم المشروع');
    if (!projectFiles(product, id).length) bad('لا توجد مواد لهذا المشروع');
    setProject(product, id, { status: 'received', qc_status: null, editing_status: null, edit_started_at: null, edited_at: null, ready_at: null, delivery_status: 'Pending' });
    closeReviews('late_media', product, id, by, 'inspect again'); enqueue('inspect', product, id); return log('inspection requested again');
  }
  if (action === 'edit_again') {
    if (!p.plan || ['delivering', 'delivered', 'received', 'inspecting'].includes(p.status)) bad('لا يوجد فيديو لتعديله');
    setProject(product, id, { status: 'editing', qc_status: null, edited_at: null, ready_at: null, delivery_status: 'Pending' });
    closeReviews('template', product, id, by, 'returned'); enqueue('plan', product, id, { feedback: String(body.note ?? '').slice(0, 1000) }); return log('new edit requested');
  }
  if (action === 'set_location') {
    const c = body.link ? findCoords(body.link) : findCoords(`${body.lat},${body.lng}`); if (!c) bad('الموقع غير صحيح. أدخل خط العرض وخط الطول.');
    if (['ready', 'delivering', 'delivered'].includes(p.status)) bad('لا يمكن تغيير الموقع بعد التجهيز');
    setLocation(product, id, c.lat, c.lng); enqueue('duplicate', product, id); return log('location entered manually');
  }
  if (action === 'approve_location') {
    if (p.lat == null) bad('لا يوجد موقع');
    setProject(product, id, { location_ok: 1, duplicate: 'Approved' }); closeReviews('duplicate_location', product, id, by, 'approved'); resume(product, id); return log('location approved');
  }
  if (action === 'reject_location') {
    setProject(product, id, { lat: null, lng: null, maps_url: null, location_at: null, location_ok: 0, duplicate: '', duplicate_of: null, duplicate_m: null }); closeReviews('duplicate_location', product, id, by, 'rejected');
    queue(lastSender(product, id), `location-rejected:${id}:${now()}`, { text: `موقع المشروع ${id} غير صحيح. أرسل رقم المشروع ثم الموقع الصحيح.` }); return log('location rejected', 'rejected');
  }
  if (action === 'approve_video') {
    if (p.status !== 'final_review') bad('الفيديو ليس بانتظار الاعتماد');
    if (!templateApproved(product, productConfig(product).template, p.template_version, by)) bad('تغير القالب بعد إنشاء هذا الفيديو. اطلب مونتاجاً جديداً ثم اعتمده.');
    return log('first template video approved');
  }
  if (action === 'deliver') {
    if (p.status !== 'ready') bad('المشروع ليس جاهزاً للتسليم');
    const at = body.at ? new Date(body.at) : new Date(); if (isNaN(at) || at > Date.now() + 60000 || (p.received_at && at < Date.parse(p.received_at))) bad('تاريخ التسليم غير صحيح');
    enqueue('deliver', product, id, { at: at.toISOString(), ref: `dashboard:${by}`, by }); return log('delivery confirmed in the dashboard');
  }
  if (action === 'note') { setProject(product, id, { notes: String(body.note ?? '').slice(0, 2000) }); return log('note changed'); }
  if (action === 'exclude_file' || action === 'restore_file') {
    if (!update('files', { status: action === 'exclude_file' ? 'excluded' : 'stored' }, { id: body.fileId ?? '', product, project_id: id })) bad('الملف غير موجود'); return log(action === 'exclude_file' ? 'file left out' : 'file restored');
  }
  bad('إجراء غير معروف');
}
/** Continues a finished video that was only waiting for data. */
function resume(product, id) { const p = project(product, id); if (p.qc_status === 'Passed' && ['blocked', 'final_review', 'editing'].includes(p.status)) enqueue('publish', product, id); }

/** Closes a review item, with the action the person picked. */
export function resolve(reviewId, action, body, by) {
  const r = get("SELECT * FROM reviews WHERE id=? AND status='open'", reviewId); if (!r) throw new HttpError(409, 'تمت معالجة هذا البند من قبل');
  const d = JSON.parse(r.detail), done = res => { run("UPDATE reviews SET status='resolved', resolution=?, resolved_by=?, resolved_at=? WHERE id=?", res, by, now(), r.id); audit({ product: r.product, projectId: r.project_id, workflow: 'dashboard', action: `review ${r.kind}: ${res}`, actor: by }); };
  if (action === 'dismiss') { if (['inspection', 'duplicate_location', 'template'].includes(r.kind)) bad('هذا البند يحتاج قراراً'); return done('dismissed'); }
  if (action === 'assign' && d.submissionId) {
    const id = canonicalId(body.projectId), product = body.product || r.product || null; if (!id) bad('رقم المشروع غير صحيح'); if (product) productConfig(product);
    tx(() => { update('submissions', { project_id: id, product, status: 'closed' }, { id: d.submissionId }); done(`assigned to ${id}`); }); enqueue('validate', product ?? 'any', id, { key: d.submissionId, submissionId: d.submissionId }); return;
  }
  if (action === 'add_employee' && r.kind === 'unknown_sender') { saveEmployee({ phone: d.phone, name: body.name || d.name, products: body.products ?? [], active: true }, by); run("UPDATE events SET status='new', attempts=0 WHERE sender=? AND status='held'", d.phone); done('added as employee'); return wake(); }
  if (action === 'retry' && r.kind === 'failed_message') { update('events', { status: 'new', attempts: 0, error: null }, { id: d.eventId }); done('tried again'); return wake(); }
  if (action === 'retry' && r.kind === 'job_failed') { if (!retry(d.jobId)) bad('توجد محاولة أخرى تعمل الآن'); done('tried again'); return wake(); }
  const map = { inspection: ['approve', 'reject', 'reinspect'], duplicate_location: ['approve_location', 'reject_location'], template: ['approve_video', 'edit_again'], missing_gps: ['set_location'], late_media: ['reinspect'], delivery_problem: ['deliver'] };
  if (map[r.kind]?.includes(action)) { act(r.product, r.project_id, action, body, by); if (get('SELECT status FROM reviews WHERE id=?', r.id).status === 'open') done(action); return; }
  bad('إجراء غير معروف');
}
export function saveEmployee(e, by) {
  const phone = String(e.phone ?? '').replace(/\D/g, '').replace(/^00/, ''), name = String(e.name ?? '').trim(); if (!/^\d{8,15}$/.test(phone) || !name) bad('أدخل الاسم ورقم الهاتف مع رمز الدولة');
  const products = (e.products ?? []).filter(p => config().products[p]);
  insert('employees', { phone, name, products }, true); update('employees', { name, products, active: e.active === false ? 0 : 1 }, { phone }); audit({ workflow: 'settings', action: `employee saved: ${name}`, actor: by });
}
