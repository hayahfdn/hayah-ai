// The ten project steps. Each one can be repeated safely.
import fs from 'node:fs';
import path from 'node:path';
import { config, productConfig, approveTemplate } from './config.js';
import { DATA, all, get, run, insert, update, tx, audit, openReview, closeReviews, project, setProject } from './db.js';
import { findInSheet, saveFromSheet, writeSourceDate } from './projects.js';
import { drive, connected as driveConnected } from './google.js';
import { linked, progress, sendVideo, sendDelivery } from './hayah.js';
import * as claude from './claude.js';
import { probe, technicalCheck, frames, exec, sha256 } from './media.js';
import { render, checkTimeline, qualityCheck, whatsappCopy } from './render.js';
import { queue, managers, readyTargets } from './notify.js';
import { define, enqueue } from './jobs.js';
import { distanceMeters, localTime, mapsUrl, nameSimilarity, now, uid, validCoords, canonicalId, PermanentError } from './util.js';

/** Inside HAYAH, work continues without Google Drive. Files stay on the server and are archived once Drive is connected. */
const driveOn = () => driveConnected() || !linked();
// Order numbers can change, so folders are tied to the order itself.
const work = (product, id) => { const o = project(product, id)?.hayah_id, d = path.join(DATA, 'work', product, o ? `order-${o}` : id); fs.mkdirSync(d, { recursive: true }); return d; };
const projectFiles = (product, id, kinds = ['video', 'photo']) => all(`SELECT * FROM files WHERE product=? AND project_id=? AND status<>'excluded' AND kind IN (${kinds.map(() => '?').join(',')}) ORDER BY created_at, rowid`, product, id, ...kinds);
const refs = files => { let v = 0, p = 0; return files.map(f => ({ ...f, ref: f.kind === 'video' ? `V${String(++v).padStart(2, '0')}` : `P${String(++p).padStart(2, '0')}`, probe: JSON.parse(f.probe) })); };
const stageAr = (product, ids) => ids.map(i => productConfig(product).stages.find(s => s.id === i)?.ar ?? i).join('، ');
export const asset = slot => { const a = get('SELECT * FROM assets WHERE slot=?', slot); return a && fs.existsSync(a.path) ? a.path : null; };
const dashboard = () => config().business.publicUrl ? ` ${config().business.publicUrl}` : '';

// WF-03 ---------------------------------------------------------------------
define('validate', async ({ product, id, submissionId }) => {
  const s = get('SELECT * FROM submissions WHERE id=?', submissionId), hint = s.product, tell = s.source === 'whatsapp' ? s.sender : null;
  const found = (await findInSheet(id, hint)).filter(x => config().products[x.product].enabled);
  if (found.length !== 1) {
    const many = found.length > 1, message = many ? `الرقم ${id} موجود أكثر من مرة (${found.map(f => `${f.tab} صف ${f.row}`).join('، ')})` : `رقم المشروع ${id} غير موجود في ${linked() ? 'نظام حياة' : 'الجدول'}`;
    update('submissions', { status: 'review' }, { id: s.id }); openReview(many ? 'duplicate_project' : 'unknown_project', { key: s.id, product: hint, projectId: id, submissionId: s.id, message });
    queue(tell, `unknown:${s.id}`, { text: `${message}. تم حفظ المواد وإرسالها للمراجعة.` }); managers(hint, `unknown:${s.id}`, `${message}. المرسل: ${s.sender_name}.${dashboard()}`);
    return { outcome: 'review', action: many ? 'Project ID is repeated in the sheet' : 'Project ID not found in the sheet' };
  }
  const x = found[0]; product = x.product; saveFromSheet(x);
  const p = project(product, id);
  tx(() => {
    for (const f of all('SELECT * FROM files WHERE submission_id=?', s.id)) {
      const same = get("SELECT id FROM files WHERE product=? AND project_id=? AND sha256=? AND id<>? AND status<>'excluded'", product, id, f.sha256, f.id);
      update('files', { product, project_id: id, status: same ? 'excluded' : 'stored' }, { id: f.id });
    }
    update('submissions', { product, status: 'accepted' }, { id: s.id });
  });
  const cert = projectFiles(product, id, ['certificate']).length > 0, n = projectFiles(product, id).filter(f => f.submission_id === s.id).length;
  const late = n > 0 && ['approved', 'editing', 'final_review', 'blocked', 'ready', 'delivering', 'delivered'].includes(p.status);
  if (late) openReview('late_media', { product, projectId: id, key: s.id, message: `وصلت مواد جديدة للمشروع ${id} بعد اعتماد مواده. لم يتغير الفيديو.` });
  if (['ready', 'delivering', 'delivered'].includes(p.status)) return { product, outcome: late ? 'review' : 'ok', action: `new material for a ${p.status} project was stored` };
  const first = !p.received_at;
  setProject(product, id, { received_at: p.received_at ?? s.first_at, message_ref: p.message_ref ?? s.message_ref, employee: p.employee ?? s.sender_name, legacy: 0, ...(first || (n > 0 && !late) ? { status: 'received' } : {}) });
  const wrote = await writeSourceDate(product, id, 'received', p.received_at ?? s.first_at);
  if (config().notifications.confirmReceipt) queue(tell, `received:${s.id}`, { text: `تم استلام المشروع ${id}: ${n} ملف${s.lat != null ? ' مع الموقع' : ''}${cert ? ' مع الشهادة' : ''}. بدأ الفحص.` });
  return { product, next: 'gps', payload: { submissionId: s.id }, action: `received ${n} files, sheet date: ${wrote}` };
});

// WF-04 ---------------------------------------------------------------------
define('gps', async ({ product, id, submissionId }) => {
  const s = submissionId && get('SELECT * FROM submissions WHERE id=?', submissionId), p = project(product, id);
  if (s?.lat != null && validCoords(s.lat, s.lng)) { setLocation(product, id, s.lat, s.lng); return { next: 'duplicate', payload: { submissionId }, action: 'location saved' }; }
  if (p.lat == null && productConfig(product).requireGps) {
    openReview('missing_gps', { product, projectId: id, message: `موقع المشروع ${id} غير موجود` });
    queue(s?.source === 'whatsapp' ? s.sender : null, `gps:${id}:${submissionId}`, { text: `موقع المشروع ${id} غير موجود. أرسل رقم المشروع ثم الموقع من واتساب.` }); managers(product, `gps:${id}`, `المشروع ${id} وصل بدون موقع.`);
    return { next: afterLocation(product, id), outcome: 'review', action: 'location missing' };
  }
  return { next: afterLocation(product, id), action: 'location unchanged' };
});
export function setLocation(product, id, lat, lng) {
  setProject(product, id, { lat: Number(lat), lng: Number(lng), maps_url: mapsUrl(lat, lng), location_at: now(), location_ok: 0, duplicate: '', duplicate_of: null, duplicate_m: null }); closeReviews('missing_gps', product, id, 'system', 'location received');
}
/** Media is inspected only while the project still needs it. */
const afterLocation = (product, id) => { const p = project(product, id); return p.status === 'received' && projectFiles(product, id).length ? 'inspect' : p.qc_status === 'Passed' ? 'publish' : null; };

// WF-05 ---------------------------------------------------------------------
define('duplicate', async ({ product, id, submissionId }) => {
  const p = project(product, id), limit = config().maps.duplicateMeters;
  const near = all('SELECT product, project_id, lat, lng FROM projects WHERE lat IS NOT NULL AND NOT (product=? AND project_id=?)', product, id).map(o => ({ ...o, m: distanceMeters(p, o) })).filter(o => o.m <= limit).sort((a, b) => a.m - b.m);
  if (near.length) {
    const o = near[0], m = Math.round(o.m);
    setProject(product, id, { duplicate: 'Review', duplicate_of: near.map(n => n.project_id).join(', '), duplicate_m: m, location_ok: 0 });
    openReview('duplicate_location', { product, projectId: id, others: near.slice(0, 5).map(n => ({ product: n.product, id: n.project_id, meters: Math.round(n.m), url: mapsUrl(n.lat, n.lng) })), url: p.maps_url, message: `موقع المشروع ${id} يبعد ${m} متر عن المشروع ${o.project_id}` });
    managers(product, `duplicate:${id}:${p.location_at}`, `تنبيه: موقع المشروع ${id} يبعد ${m} متر عن المشروع ${o.project_id}. الحد ${limit} متر. يلزم اعتماد الموقع من لوحة التحكم.`);
  } else setProject(product, id, { duplicate: 'No', location_ok: 1 });
  return { next: afterLocation(product, id), payload: { submissionId }, outcome: near.length ? 'review' : 'ok', action: near.length ? `possible duplicate of ${near[0].project_id} at ${Math.round(near[0].m)} m` : 'location is unique' };
});

// WF-06 ---------------------------------------------------------------------
define('inspect', async ({ product, id }) => {
  const c = config(), pc = productConfig(product), dir = path.join(work(product, id), 'frames'); setProject(product, id, { status: 'inspecting' });
  const files = refs(projectFiles(product, id)), checks = {}, problems = [];
  fs.rmSync(dir, { recursive: true, force: true });
  for (let i = 0; i < files.length; i += 3) await Promise.all(files.slice(i, i + 3).map(async f => { checks[f.ref] = fs.existsSync(f.path) ? await technicalCheck(f.path, f.probe) : { ok: false, problems: ['الملف غير موجود'] }; }));
  const broken = files.filter(f => !checks[f.ref].ok), healthy = files.filter(f => checks[f.ref].ok);
  for (const f of broken) problems.push(`${f.name}: ${checks[f.ref].problems[0]}`);
  const reused = files.map(f => ({ f, o: get('SELECT project_id, product FROM files WHERE sha256=? AND project_id IS NOT NULL AND NOT (product=? AND project_id=?)', f.sha256, product, id) })).filter(x => x.o);
  for (const { f, o } of reused) problems.push(`${f.name}: الملف نفسه موجود في المشروع ${o.project_id}`);
  const required = pc.stages.filter(s => s.required).map(s => s.id); let ai = null, usage = null, seen = {};
  if (healthy.length) {
    // Every file is seen at least once. Videos get more frames when there is room.
    const vids = healthy.filter(f => f.kind === 'video').length, per = Math.max(1, Math.min(c.ai.framesPerVideo, Math.floor((c.ai.maxImages - (healthy.length - vids)) / Math.max(vids, 1)))), items = [];
    if (healthy.length > c.ai.maxImages) problems.push(`عدد الملفات أكبر من الحد. تم فحص أول ${c.ai.maxImages}`);
    for (const f of healthy.slice(0, c.ai.maxImages)) items.push({ ref: f.ref, kind: f.kind, duration: f.probe.type === 'video' ? f.probe.duration : 0, audio: f.probe.audio, frames: await frames(f.path, f.probe, per, f.kind === 'photo' ? c.ai.photoSize : c.ai.frameSize, dir, f.ref) });
    ({ data: ai, usage } = await claude.inspect({ product: pc.name, projectId: id, stages: pc.stages, items }));
    const valid = new Set(pc.stages.map(s => s.id)); for (const a of ai.files) if (healthy.some(f => f.ref === a.ref)) seen[a.ref] = { ...a, stages: a.quality === 'poor' ? [] : a.stages.filter(s => valid.has(s)) };
  }
  const done = pc.stages.map(s => s.id).filter(s => Object.values(seen).some(a => a.stages.includes(s))), missing = required.filter(s => !done.includes(s)), doubts = [], p = project(product, id);
  if (ai) {
    const n = canonicalId(ai.plaque.project_number);
    if (n && n !== id) doubts.push(`رقم اللوحة ${n} لا يطابق المشروع ${id}`); if (!n) doubts.push('رقم المشروع غير مقروء على اللوحة');
    if (!ai.same_project) doubts.push(`المواد قد تكون من أكثر من مشروع: ${ai.same_project_reason}`);
    if (ai.confidence < c.ai.minConfidence) doubts.push(`ثقة الفحص منخفضة (${Math.round(ai.confidence * 100)}%)`);
    const sim = ai.plaque.names.length ? nameSimilarity(ai.plaque.names.join(' '), p.customer) : null; if (c.ai.nameCheck && sim !== null && sim < 0.5) doubts.push(`الاسم على اللوحة «${ai.plaque.names.join('، ')}» يختلف عن الجدول «${p.customer}»`);
    const omitted = healthy.filter(f => !seen[f.ref]); if (omitted.length) doubts.push(`لم يكتمل فحص ${omitted.length} ملف`);
  }
  if (reused.length) doubts.push('توجد ملفات مستخدمة في مشروع آخر'); if (broken.length) doubts.push(`${broken.length} ملف تالف`);
  const status = !healthy.length ? 'Rejected' : missing.length ? 'Incomplete' : doubts.length ? 'Needs human review' : 'Approved';
  const report = { projectId: id, product, status, completed: done, missing, quality: Object.fromEntries(files.map(f => [f.ref, { name: f.name, fileId: f.id, kind: f.kind, duration: f.probe.duration, width: f.probe.width, height: f.probe.height, technical: checks[f.ref], ai: seen[f.ref] ?? null }])),
    problems: [...problems, ...doubts, ...(ai?.problems ?? [])], recommendations: ai?.recommendations ?? ['أعد إرسال المواد'], plaque: ai?.plaque ?? null, confidence: ai?.confidence ?? null, approval: status === 'Approved' ? 'Automatic' : 'Pending', inspectedAt: now(), model: usage };
  setProject(product, id, { inspection_status: status, missing, report }); fs.rmSync(dir, { recursive: true, force: true }); closeReviews('inspection', product, id, 'system', 'inspected again');
  if (status === 'Approved') { approve(product, id, 'Claude'); return { next: 'archive', action: 'inspection approved' }; }
  setProject(product, id, { status: status === 'Incomplete' ? 'incomplete' : 'review' });
  openReview('inspection', { product, projectId: id, result: status, message: missing.length ? `مراحل ناقصة: ${stageAr(product, missing)}` : report.problems[0] ?? status });
  const last = get("SELECT * FROM submissions WHERE product=? AND project_id=? AND source='whatsapp' ORDER BY rowid DESC", product, id), text = missing.length ? `مواد المشروع ${id} ناقصة. المطلوب: ${stageAr(product, missing)}.` : `مواد المشروع ${id} تحتاج مراجعة: ${doubts.concat(problems)[0] ?? ''}`, tag = `${id}:${report.inspectedAt}`;
  if (missing.length || !healthy.length) queue(last?.sender, `inspect:${tag}`, { text: `${text}${missing.length ? ' أرسل رقم المشروع ثم المواد الناقصة.' : ''}` }); managers(product, `inspect:${tag}`, text + dashboard());
  return { outcome: 'review', action: `inspection result: ${status}${missing.length ? ` (missing ${missing.join(', ')})` : ''}` };
});
export function approve(product, id, by) { setProject(product, id, { status: 'approved', approved_at: now(), approved_by: by, editing_status: 'Waiting' }); closeReviews('inspection', product, id, by, 'approved'); }

// WF-07 ---------------------------------------------------------------------
const folders = (product, id) => {
  const f = productConfig(product).folder, p = project(product, id); let name = p.folder;
  // The name is fixed at first use. A number that belonged to another order before never leads into that order's folder.
  if (!name) { name = get('SELECT 1 x FROM projects WHERE product=? AND folder=? AND project_id<>?', product, id, id) ? `${id} (${p.hayah_id ?? uid()})` : id; update('projects', { folder: name }, { product, project_id: id }); }
  return { raw: [f, 'Raw', name], final: [f, 'Final', name] };
};
async function uploadDocument(parts, name, body, replaceKey) { if (!driveOn()) return null; const f = path.join(work(...parts.owner), name); fs.writeFileSync(f, body); return drive.upload({ folderId: (await drive.folder(parts.path)).id, name, path: f, mime: name.endsWith('.json') ? 'application/json' : 'text/plain', sha256: await sha256(f), replaceKey }); }
define('archive', async ({ product, id, catchUp }) => {
  if (!driveOn()) return { next: 'plan', action: 'files kept on the server, Google Drive is not connected' };
  const p = project(product, id), { raw } = folders(product, id), owner = [product, id], tz = config().business.timezone; await drive.check();
  let uploaded = 0, kept = 0;
  for (const f of projectFiles(product, id)) {
    if (f.drive_id) { kept++; continue; }
    if (await sha256(f.path) !== f.sha256) throw new PermanentError(`تغير محتوى الملف ${f.name} بعد استلامه`);
    const r = await drive.upload({ folderId: (await drive.folder([...raw, f.kind === 'video' ? 'Raw Videos' : 'Original Photos'])).id, name: f.name, path: f.path, mime: f.mime, sha256: f.sha256 });
    update('files', { drive_id: r.id, drive_url: r.url }, { id: f.id }); r.existed ? kept++ : uploaded++;
  }
  if (p.lat != null) await uploadDocument({ owner, path: [...raw, 'GPS Information'] }, `${id}_location.txt`, `Project ID: ${id}\nLatitude: ${p.lat}\nLongitude: ${p.lng}\nGoogle Maps: ${p.maps_url}\nCreated: ${localTime(p.location_at, tz)} (${tz})\n`, 'gps');
  await uploadDocument({ owner, path: [...raw, 'Inspection Report'] }, `${id}_inspection.json`, JSON.stringify(JSON.parse(p.report), null, 2), 'report');
  const url = (await drive.folder(raw)).url; setProject(product, id, { raw_url: url, archived_at: now() });
  if (linked()) await progress(product, id, 'archived', `حُفظت مواد المشروع ${id} في Google Drive`, { raw_folder_url: url });
  if (catchUp && ['ready', 'delivering', 'delivered'].includes(p.status) && p.final_file && fs.existsSync(p.final_file)) setProject(product, id, { final_url: (await driveVideo(product, id)).url });
  return { next: catchUp ? null : 'plan', action: `archived ${uploaded} files, ${kept} already there` };
});

// WF-08 ---------------------------------------------------------------------
const edited = (product, id) => { const r = JSON.parse(project(product, id).report); return refs(projectFiles(product, id)).filter(f => r.quality[f.ref]?.fileId === f.id && r.quality[f.ref].technical.ok).map(f => ({ ref: f.ref, fileId: f.id, path: f.path, type: f.probe.type, duration: f.probe.duration, width: f.probe.width, height: f.probe.height, audio: f.probe.audio, stages: r.quality[f.ref].ai?.stages ?? [], ai: r.quality[f.ref].ai })); };
define('plan', async ({ product, id, feedback }) => {
  const pc = productConfig(product), t = config().templates[pc.template], p = project(product, id), files = edited(product, id); setProject(product, id, { status: 'editing', editing_status: 'Planning', edit_started_at: p.edit_started_at ?? now() });
  await progress(product, id, `editing:${p.approved_at}`, `بدأ مونتاج فيديو المشروع ${id}`, { step: 'editing', ...(p.maps_url ? { maps_url: p.maps_url } : {}) });
  // A manager may approve incomplete material, so only stages that exist are required here.
  const present = new Set(files.flatMap(f => f.stages)), stages = pc.stages.filter(s => s.required || present.has(s.id)).map(s => ({ ...s, required: s.required && present.has(s.id) })).filter(s => present.has(s.id));
  const facts = files.map(f => ({ ref: f.ref, type: f.type, duration: +f.duration.toFixed(1), shape: f.height >= f.width ? 'vertical' : 'horizontal', sound: f.audio, stages: f.stages, quality: f.ai?.quality, best: [f.ai?.best_start, f.ai?.best_end], description: f.ai?.description }));
  let fix = null, out;
  for (let i = 0; i < 3; i++) { const r = await claude.plan({ projectId: id, stages, template: t, files: facts, fix, feedback }); out = checkTimeline(r.data, files, stages, t); if (!out.errors.length) break; fix = out.errors.join('; '); }
  if (out.errors.length) throw new PermanentError(`لم ينتج جدول مونتاج صالح: ${out.errors.join('; ')}`);
  const timeline = { ...out.timeline, templateVersion: t.version, files: Object.fromEntries(files.map(f => [f.ref, f.fileId])) };
  setProject(product, id, { plan: timeline, editing_status: 'Planned', template_version: t.version });
  await uploadDocument({ owner: [product, id], path: [...folders(product, id).final, 'Editing Instructions'] }, `${id}_timeline.json`, JSON.stringify(timeline, null, 2), 'timeline');
  return { next: 'render', action: `timeline with ${timeline.stages.length} stages, ${timeline.opening.length} opening clips, ${timeline.photos.length} photos` };
});

// WF-09 ---------------------------------------------------------------------
define('render', async ({ product, id }) => {
  const pc = productConfig(product), t = config().templates[pc.template], p = project(product, id), timeline = JSON.parse(p.plan), files = edited(product, id), report = JSON.parse(p.report), dir = work(product, id), plaque = report.plaque && { ...report.plaque };
  setProject(product, id, { editing_status: 'Rendering', template_version: t.version });
  if (plaque) plaque.image = await plaqueImage(plaque, files, report, path.join(dir, 'plaque.png'));
  const country = p.country || plaque?.country_ar || '', output = path.join(dir, `${id}.mp4`), started = Date.now();
  const r = await render({ timeline, files, template: t, project: { ...p, country }, plaque, output, dir: path.join(dir, 'render'), assets: { logo: asset('logo'), music1: asset('music1'), music2: asset('music2'), outro: asset(`outro_${product}`) ?? asset('outro') } });
  setProject(product, id, { final_file: output, editing_status: 'Rendered', qc_status: 'Pending', qc: { expected: r.duration, segments: r.segments } });
  return { next: 'qc', action: `rendered ${r.duration.toFixed(1)}s video in ${Math.round((Date.now() - started) / 1000)}s` };
});
async function plaqueImage(q, files, report, out) {
  const f = files.find(x => x.ref === q.best_ref), b = q.box; if (!f || b?.length !== 4 || !(b[2] - b[0] > 0.05 && b[3] - b[1] > 0.03) || b.some(x => x < 0 || x > 1)) return null;
  // The box was measured on one sampled frame, so the same moment is used here.
  const at = f.type === 'video' ? Math.min(Math.max(0, q.best_time || 0), Math.max(0, f.duration - 0.2)) : 0, pad = 0.01, x = Math.max(0, b[0] - pad), y = Math.max(0, b[1] - pad), w = Math.min(1, b[2] + pad) - x, h = Math.min(1, b[3] + pad) - y;
  await exec('ffmpeg', ['-nostdin', '-v', 'error', '-y', ...(f.type === 'video' ? ['-ss', at.toFixed(2)] : []), '-i', f.path, '-frames:v', '1', '-vf', `crop=iw*${w}:ih*${h}:iw*${x}:ih*${y},scale=iw*2:-1:flags=lanczos`, out]); return out;
}

const templateOk = p => p.template_version <= config().templates[productConfig(p.product).template].approvedVersion;

// WF-10 ---------------------------------------------------------------------
define('qc', async ({ product, id }) => {
  const p = project(product, id), t = config().templates[productConfig(product).template], q = JSON.parse(p.qc), r = await qualityCheck(p.final_file, t, q.expected, q.segments?.find(s => s.kind === 'dua'));
  setProject(product, id, { qc: { ...q, ...r }, qc_status: r.ok ? 'Passed' : 'Failed', editing_status: r.ok ? 'Completed' : 'Failed', ...(r.ok ? { edited_at: now() } : {}) });
  if (!r.ok) throw new PermanentError(`الفيديو لم يجتز الفحص: ${r.checks.filter(c => !c.ok).map(c => `${c.name} ${c.detail}`).join('، ')}`);
  const small = path.join(work(product, id), `${id}_whatsapp.mp4`); setProject(product, id, { whatsapp_file: config().notifications.sendVideoOnWhatsapp ? await whatsappCopy(p.final_file, small, q.expected) : null });
  if (!templateOk(p)) {
    setProject(product, id, { status: 'final_review' }); openReview('template', { product, projectId: id, template: productConfig(product).template, version: p.template_version, message: `أول فيديو بقالب ${productConfig(product).name} (نسخة ${p.template_version}). يلزم اعتماده قبل استخدامه لبقية المشاريع.` });
    await progress(product, id, `review:${p.approved_at}`, `فيديو المشروع ${id} بانتظار الاعتماد في مونتاج المشاريع`, { step: 'review' });
    managers(product, `template:${productConfig(product).template}:${p.template_version}:${id}`, `فيديو المشروع ${id} جاهز لاعتماد القالب.${dashboard()}`); return { outcome: 'review', action: 'quality check passed, waiting for template approval' };
  }
  return { next: 'publish', action: 'quality check passed' };
});
export const templateApproved = (product, name, version, by) => {
  if (!approveTemplate(name, version, by)) return false;
  for (const p of all("SELECT * FROM projects WHERE status='final_review' AND template_version=?", version)) if (productConfig(p.product).template === name) { closeReviews('template', p.product, p.project_id, by, 'approved'); enqueue('publish', p.product, p.project_id); }
  return true;
};

// WF-11 ---------------------------------------------------------------------
const driveVideo = async (product, id) => { const f = project(product, id).final_file; return drive.upload({ folderId: (await drive.folder([...folders(product, id).final, 'Final Video'])).id, name: `${id}.mp4`, path: f, mime: 'video/mp4', sha256: await sha256(f), replaceKey: 'final' }); };
define('publish', async ({ product, id }) => {
  const p = project(product, id), pc = productConfig(product), { final } = folders(product, id); if (['ready', 'delivering', 'delivered'].includes(p.status)) return { outcome: 'skipped', action: 'already published' };
  if (p.qc_status !== 'Passed') throw new PermanentError('لا يمكن النشر قبل اجتياز فحص الجودة');
  if (!templateOk(p)) return { outcome: 'review', action: 'waiting for template approval' };
  const cert = projectFiles(product, id, ['certificate']).at(-1), blocked = [];
  if (pc.requireGps && p.lat == null) blocked.push('الموقع'); if (p.lat != null && !p.location_ok) blocked.push('اعتماد الموقع'); if (pc.requireCertificate && !cert && !linked()) { blocked.push('شهادة الوقف'); openReview('missing_certificate', { product, projectId: id, message: `شهادة الوقف للمشروع ${id} غير موجودة` }); }
  let v = driveOn() ? await driveVideo(product, id) : { url: null };
  setProject(product, id, { final_url: v.url });
  if (blocked.length) { setProject(product, id, { status: 'blocked' }); managers(product, `blocked:${id}:${blocked.join()}`, `فيديو المشروع ${id} مكتمل. قبل التسليم ينقص: ${blocked.join('، ')}.${dashboard()}`); return { outcome: 'review', action: `video saved, waiting for: ${blocked.join('، ')}` }; }
  // HAYAH keeps the video on its final videos page and prepares the waqf certificate from the order's data.
  if (linked()) { const h = await sendVideo(product, id, p.final_file, await sha256(p.final_file), config().templates[pc.template].approvedBy ?? 'template'); if (!v.url) { v = h; setProject(product, id, { final_url: h.url }); } }
  let c = null; if (cert && driveOn()) { c = await drive.upload({ folderId: (await drive.folder([...final, 'Waqf Certificate'])).id, name: cert.name, path: cert.path, mime: cert.mime, sha256: cert.sha256 }); update('files', { drive_id: c.id, drive_url: c.url }, { id: cert.id }); }
  const text = [`جاهز للتسليم: المشروع ${id}`, p.customer, `الفيديو: ${v.url}`, p.maps_url && `الموقع: ${p.maps_url}`, c && `شهادة الوقف: ${c.url}`, '', `بعد التسليم أرسل: ${id} تم التسليم`].filter(x => x !== null && x !== undefined && x !== false).join('\n');
  // The status and its messages are saved together, so a restart can lose neither.
  tx(() => {
  setProject(product, id, { status: 'ready', ready_at: now(), delivery_status: 'جاهز للتسليم' }); closeReviews('missing_certificate', product, id, 'system', 'received');
  for (const r of readyTargets(product)) {
    const tag = `${product}:${id}:${p.edited_at}`;
    queue(r, `ready:${tag}`, { text, params: [id, v.url, p.maps_url ?? '-', c?.url ?? '-'] }, 'ready');
    if (p.whatsapp_file) queue(r, `ready-video:${tag}`, { text: `فيديو المشروع ${id}`, file: p.whatsapp_file, mime: 'video/mp4', name: `${id}.mp4` }, 'media');
    if (cert) queue(r, `ready-cert:${tag}`, { text: `شهادة المشروع ${id}`, file: cert.path, mime: cert.mime, name: cert.name }, 'media');
  }
  });
  return { action: `ready for delivery, ${readyTargets(product).length} recipients` };
});

// WF-12 ---------------------------------------------------------------------
define('deliver', async ({ product, id, at, ref, by, sender }) => {
  const p = project(product, id);
  if (linked() && p.status === 'ready') {
    // In HAYAH a manager approves every delivery. The time of the message is kept with it.
    const { state } = await sendDelivery(product, id, { at, ref, by, sender });
    setProject(product, id, { status: state === 'delivered' ? 'delivered' : 'delivering', delivered_at: at, delivery_ref: ref, delivery_status: state === 'delivered' ? 'تم التسليم' : 'بانتظار اعتماد المدير' });
    if (state !== 'delivered') { queue(sender, `delivering:${product}:${id}:${ref}`, { text: `وصل تأكيد تسليم المشروع ${id}. ينتظر اعتماد المدير في نظام حياة.` }); return { actor: by, action: 'delivery sent to HAYAH for approval' }; }
  } else if (p.status !== 'delivered') {
    if (p.status !== 'ready') throw new PermanentError(`المشروع ${id} ليس جاهزاً للتسليم`);
    setProject(product, id, { status: 'delivered', delivered_at: at, delivery_ref: ref, delivery_status: 'تم التسليم' });
  }
  const now_ = project(product, id), tz = config().business.timezone, wrote = await writeSourceDate(product, id, 'delivered', now_.delivered_at);
  await uploadDocument({ owner: [product, id], path: [...folders(product, id).final, 'Delivery Records'] }, `${id}_delivery.txt`, `Project ID: ${id}\nDelivered: ${localTime(now_.delivered_at, tz)} (${tz})\nConfirmed by: ${by}\nMessage reference: ${now_.delivery_ref}\n`, 'delivery');
  queue(sender, `delivered:${product}:${id}`, { text: `تم تسجيل تسليم المشروع ${id} بتاريخ ${localTime(now_.delivered_at, tz).slice(0, 16)}.` }); closeReviews('delivery_problem', product, id, by, 'delivered');
  return { actor: by, action: `delivered, sheet date: ${wrote}` };
});
export { edited, projectFiles, insert, uid };
