import { h, fill, logText, actor, toast, api, run, link, setZone, date, hours, field, select } from './ui.js';
import { settingsPage } from './settings.js';

const app = document.getElementById('app'), RANK = { viewer: 0, staff: 1, manager: 2, admin: 3 }; let me, timer;
const can = r => RANK[me.role] >= RANK[r], productName = p => me.products.find(x => x.id === p)?.name ?? '';
const TONE = { incomplete: 'hold', review: 'hold', final_review: 'hold', blocked: 'hold', rejected: 'bad', ready: 'good', delivered: 'good', new: 'idle', manual: 'idle' };
const tag = s => h('span', { class: `tag ${TONE[s] ?? ''}` }, me.statuses[s] ?? s);
const ACT = { approve: 'اعتماد المواد', reject: 'رفض المواد', reinspect: 'فحص من جديد', approve_location: 'اعتماد الموقع', reject_location: 'رفض الموقع', approve_video: 'اعتماد الفيديو والقالب', edit_again: 'طلب تعديل', set_location: 'حفظ الموقع', deliver: 'تسجيل التسليم', retry: 'إعادة المحاولة', dismiss: 'إغلاق البند', assign: 'ربط بالمشروع', add_employee: 'إضافة كموظف' };

function login() {
  const u = h('input', { autocomplete: 'username', required: true, class: 'ltr' }), p = h('input', { type: 'password', autocomplete: 'current-password', required: true, class: 'ltr' });
  app.replaceChildren(h('div', { class: 'login' }, h('div', { class: 'brand' }, 'حياة'), h('div', { class: 'muted' }, 'إدارة مواد المشاريع'), h('form', { onsubmit: run(async () => { await api('POST', '/api/login', { username: u.value, password: p.value }); await start(); }) }, field('اسم المستخدم', u), field('كلمة المرور', p), h('button', { class: 'btn' }, 'تسجيل الدخول'))));
}
const PAGES = [['projects', 'المشاريع', 'viewer'], ['reviews', 'تحتاج قراراً', 'staff'], ['upload', 'رفع مواد', 'staff'], ['reports', 'التقارير', 'viewer'], ['activity', 'السجل', 'staff'], ['settings', 'الإعدادات', 'admin']];
const badge = h('span', { class: 'count', hidden: true });
async function start() {
  const r = await fetch('api/me'); if (r.headers.get('x-sign-in')) return location.replace(r.headers.get('x-sign-in')); if (!r.ok) return login(); me = await r.json(); setZone(me.timezone); document.documentElement.classList.toggle('hayah', Boolean(me.linked));
  const main = h('main', { id: 'main' });
  app.replaceChildren(h('header', { class: 'top' }, h('a', { class: 'brand', href: '#projects' }, 'حياة'), h('nav', { 'aria-label': 'الصفحات' }, PAGES.filter(p => can(p[2])).map(([id, t]) => h('a', { href: '#' + id, 'data-id': id }, t, id === 'reviews' && badge))), h('div', { class: 'who row' }, h('span', { class: 'muted' }, me.name), me.linked ? h('a', { class: 'btn plain', href: '/' }, 'العودة إلى نظام حياة') : h('button', { class: 'btn plain', onclick: run(async () => { await api('POST', '/api/logout'); location.hash = ''; login(); }) }, 'خروج'))), main);
  route();
}
async function route() {
  if (!me || !document.getElementById('main')) return; clearInterval(timer);
  const [page, ...rest] = (location.hash.slice(1) || 'projects').split('/'), main = document.getElementById('main'), id = page === 'p' ? 'projects' : page;
  for (const a of document.querySelectorAll('nav a')) a.dataset.id === id ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current');
  const el = h('div'); main.replaceChildren(el);
  try { await ({ projects, p: detail, reviews, upload, reports, activity, settings: e => settingsPage(e, me) }[page] ?? projects)(el, ...rest.map(decodeURIComponent)); } catch (e) { fill(el, h('div', { class: 'note bad' }, e.message)); }
}
window.addEventListener('hashchange', route);

// ---- Projects ----
const q = { product: 'wells', status: '', id: '', country: '', employee: '', dateField: 'received', from: '', to: '', page: 0 };
const query = (over = {}) => new URLSearchParams(Object.entries({ ...q, ...over }).filter(([, v]) => v !== '' && v !== 0)).toString();
function filters(s, reload) {
  const set = k => e => { q[k] = e.target.value; q.page = 0; reload(); };
  return h('div', { class: 'filters' }, field('المنتج', select([['', 'كل المنتجات'], ...me.products.map(p => [p.id, p.name])], q.product, { onchange: set('product') })), field('رقم المشروع أو الاسم', h('input', { value: q.id, type: 'search', onchange: set('id') })),
    field('الدولة', select([['', 'الكل'], ...s.filters.countries.map(c => [c, c])], q.country, { onchange: set('country') })), field('الموظف', select([['', 'الكل'], ...s.filters.employees.map(c => [c, c])], q.employee, { onchange: set('employee') })),
    field('التاريخ حسب', select([['received', 'الاستلام'], ['ordered', 'الطلب'], ['ready', 'الجاهزية'], ['delivered', 'التسليم']], q.dateField, { onchange: set('dateField') })), field('من', h('input', { type: 'date', value: q.from, onchange: set('from') })), field('إلى', h('input', { type: 'date', value: q.to, onchange: set('to') })),
    h('button', { class: 'btn plain', onclick: () => { Object.assign(q, { status: '', id: '', country: '', employee: '', from: '', to: '', page: 0 }); reload(); } }, 'مسح'));
}
async function projects(el) {
  const load = async () => {
    const [s, list] = await Promise.all([api('GET', '/api/summary?' + query()), api('GET', '/api/projects?' + query())]), t = s.totals, pick = v => () => { q.status = q.status === v ? '' : v; q.page = 0; load(); };
    badge.hidden = !s.openReviews; badge.textContent = s.openReviews; const sys = s.system, warn = [];
    if (!sys.claim || Date.now() - Date.parse(sys.claim) > 300000) warn.push('n8n لا يطلب العمل من النظام منذ أكثر من 5 دقائق. تأكد أنه يعمل.');
    const off = [[sys.whatsapp, 'واتساب'], [sys.google, 'Google'], [sys.claude, 'Claude']].filter(x => !x[0]).map(x => x[1]); if (off.length) warn.push(`غير متصل بعد: ${off.join('، ')}.`);
    const step = (k, label, hold) => h('button', { class: `${t[k] ? 'has' : ''} ${hold ? 'hold' : ''}`, 'aria-pressed': String(q.status === k), onclick: pick(k) }, h('b', {}, t[k]), h('span', {}, label)), side = (k, label, cls) => h('button', { class: cls, 'aria-pressed': String(q.status === k), onclick: pick(k) }, label, ' ', h('b', {}, t[k]));
    fill(el, h('div', { class: 'head' }, h('h1', {}, 'مشاريع ', productName(q.product)), can('staff') && h('a', { class: 'btn', href: '#upload' }, 'رفع مواد')), warn.map(w => h('div', { class: 'note' }, w)),
      h('div', { class: 'flow' }, step('inspection', 'بانتظار الفحص'), step('incomplete', 'مواد ناقصة', true), step('waiting_edit', 'بانتظار المونتاج'), step('editing', 'قيد المونتاج'), step('blocked', 'ينقصها بيانات', true), step('ready', 'جاهزة للتسليم'), step('delivered', 'تم تسليمها')),
      h('div', { class: 'side' }, side('overdue', 'متأخرة', t.overdue ? 'late' : ''), h('span', {}, 'الإجمالي ', h('b', {}, t.total)), h('span', {}, 'وصلت موادها ', h('b', {}, t.received)), side('new', 'بانتظار المواد'), side('manual', 'بدأت خارج النظام')),
      filters(s, load),
      list.items.length ? h('div', { class: 'scroll' }, h('table', {}, h('thead', {}, h('tr', {}, ['رقم المشروع', 'الاسم', 'الحالة', 'الدولة', 'الموظف', 'الاستلام', 'التسليم'].map(x => h('th', {}, x)))), h('tbody', {}, list.items.map(p => h('tr', { class: 'link', onclick: e => { if (e.target.tagName !== 'A') location.hash = `p/${p.product}/${p.id}`; } },
        h('td', { class: 'id' }, h('a', { href: `#p/${p.product}/${p.id}` }, p.id), !q.product && h('small', {}, productName(p.product))), h('td', {}, p.customer), h('td', {}, tag(p.status), p.status === 'incomplete' && h('small', {}, p.missing)), h('td', {}, p.country), h('td', {}, p.employee ?? ''), h('td', {}, date(p.received)), h('td', {}, date(p.delivered))))))) : h('div', { class: 'panel empty' }, 'لا توجد مشاريع بهذه الشروط. غيّر الشروط أو اضغط «مسح».'),
      list.total > 50 && h('div', { class: 'row', style: 'margin-top:14px' }, h('button', { class: 'btn plain', disabled: !q.page, onclick: () => { q.page--; load(); } }, 'السابق'), h('span', {}, `${q.page * 50 + 1} إلى ${Math.min(list.total, q.page * 50 + 50)} من ${list.total}`), h('button', { class: 'btn plain', disabled: (q.page + 1) * 50 >= list.total, onclick: () => { q.page++; load(); } }, 'التالي')));
  };
  await load(); timer = setInterval(() => { if (!document.hidden && !el.contains(document.activeElement)) load().catch(() => {}); }, 20000);
}

// ---- One project ----
/** A small form that opens under the button, for actions that need a note, a place or a date. */
function ask(host, action, send) {
  const input = action === 'deliver' ? h('input', { type: 'datetime-local', required: true }) : action === 'set_location' ? h('input', { class: 'ltr', required: true, placeholder: '23.7412, 90.4021' }) : h('textarea', {}), label = { deliver: 'وقت التسليم الفعلي', set_location: 'رابط Google Maps أو الإحداثيات', edit_again: 'ما المطلوب تغييره؟', reject: 'سبب الرفض (يصل إلى الموظف)' }[action];
  host.replaceChildren(h('form', { class: 'form', style: 'margin-top:12px', onsubmit: run(async () => { const v = input.value; await send(action, action === 'deliver' ? { at: new Date(v).toISOString() } : action === 'set_location' ? /^https?:/.test(v) ? { link: v } : { link: v } : { note: v }); }, 'تم') }, field(label, input, 'wide'), h('div', { class: 'row' }, h('button', { class: 'btn' }, ACT[action]), h('button', { type: 'button', class: 'btn plain', onclick: () => host.replaceChildren() }, 'إلغاء')))); input.focus();
}
const buttons = (list, host, send) => h('div', { class: 'row' }, list.map((a, i) => h('button', { class: `btn ${/^reject/.test(a) ? 'stop' : i || a === 'dismiss' ? 'plain' : ''}`, onclick: ['deliver', 'set_location', 'edit_again', 'reject'].includes(a) ? () => ask(host, a, send) : run(() => send(a, {}), 'تم') }, ACT[a])));
const preview = f => f.kind === 'video' ? h('video', { src: `api/files/${f.id}#t=1`, controls: true, preload: 'metadata' }) : f.kind === 'photo' ? h('a', { href: `api/files/${f.id}`, target: '_blank' }, h('img', { src: `api/files/${f.id}`, loading: 'lazy', alt: f.name })) : h('a', { class: 'doc', href: `api/files/${f.id}`, target: '_blank' }, 'فتح الشهادة');

async function detail(el, product, id) {
  const p = await api('GET', `/api/projects/${product}/${encodeURIComponent(id)}`), send = async (a, b) => { await api('POST', `/api/projects/${product}/${id}/${a}`, b); await route(); }, stages = me.products.find(x => x.id === product).stages, r = p.report, host = h('div'), stageAr = i => stages.find(s => s.id === i)?.ar ?? i;
  const acts = []; if (can('manager')) {
    if (['review', 'incomplete', 'rejected'].includes(p.status) && p.files.some(f => f.kind !== 'certificate')) acts.push('approve'); if (p.duplicate === 'Review') acts.push('approve_location', 'reject_location'); if (p.status === 'final_review') acts.push('approve_video'); if (p.status === 'ready') acts.push('deliver'); if (p.lat == null && p.status !== 'delivered') acts.push('set_location');
    if (p.plan && !['delivered', 'received', 'inspecting'].includes(p.status)) acts.push('edit_again'); if (p.status !== 'delivered' && p.files.some(f => f.kind !== 'certificate')) acts.push('reinspect'); if (['review', 'incomplete'].includes(p.status)) acts.push('reject'); }
  const working = p.jobs.filter(j => ['pending', 'running'].includes(j.status)), stuck = p.jobs.filter(j => j.status === 'failed'), note = h('textarea', { value: p.notes ?? '' });
  fill(el, h('div', { class: 'head' }, h('div', { class: 'row' }, h('h1', {}, `${productName(product)} ${p.id}`), tag(p.status)), h('a', { href: '#projects' }, 'كل المشاريع')),
    working.length > 0 && h('div', { class: 'note' }, 'النظام يعمل على هذا المشروع الآن.', working[0].error && ` آخر خطأ مؤقت: ${working[0].error}`), stuck.length > 0 && h('div', { class: 'note bad' }, `توقفت خطوة: ${stuck[0].error}. افتح «تحتاج قراراً» لإعادة المحاولة.`),
    acts.length > 0 && h('div', { class: 'panel' }, buttons(acts, host, send), host),
    h('div', { class: 'cols' }, h('div', {},
      p.hasVideo && h('section', { class: 'panel' }, h('h2', {}, 'الفيديو النهائي'), h('video', { class: 'final', controls: true, preload: 'metadata', src: `api/projects/${product}/${id}/video?v=${encodeURIComponent(p.edited ?? '')}` }), h('p', { class: 'row muted' }, p.final && link(p.final, 'فتح في Google Drive'), p.qc?.checks && `فحص الجودة: ${p.qc.checks.filter(c => c.ok).length} من ${p.qc.checks.length}`), p.plan?.instructions && h('p', {}, p.plan.instructions)),
      r && h('section', { class: 'panel' }, h('h2', {}, 'نتيجة الفحص'), h('ul', { class: 'stages' }, stages.map(s => h('li', { class: r.completed.includes(s.id) ? '' : 'no' }, s.ar))), r.problems.length > 0 && [h('h3', { style: 'margin-top:16px' }, 'ملاحظات'), h('ul', {}, r.problems.map(x => h('li', {}, x)))], r.recommendations.length > 0 && [h('h3', {}, 'التوصيات'), h('ul', {}, r.recommendations.map(x => h('li', {}, x)))], h('p', { class: 'muted' }, `الثقة ${r.confidence == null ? 'غير متوفرة' : Math.round(r.confidence * 100) + '%'}، ${date(r.inspectedAt, true)}`, p.approvedBy && `، اعتمده ${p.approvedBy}`)),
      h('section', { class: 'panel' }, h('h2', {}, `المواد (${p.files.filter(f => f.status !== 'excluded').length})`), p.files.length ? h('div', { class: 'files' }, p.files.map(f => { const q = r && Object.values(r.quality).find(x => x.fileId === f.id); return h('div', { class: `file ${f.status === 'excluded' ? 'off' : ''}` }, preview(f), q?.ai?.stages.length ? h('b', {}, q.ai.stages.map(stageAr).join('، ')) : f.name, q && !q.technical.ok && h('div', { class: 'tag bad' }, 'تالف'), h('div', { class: 'row' }, f.url && link(f.url, 'Drive'), can('manager') && f.kind !== 'certificate' && h('button', { class: 'btn plain', style: 'padding:1px 8px;font-size:13px', onclick: run(() => send(f.status === 'excluded' ? 'restore_file' : 'exclude_file', { fileId: f.id })) }, f.status === 'excluded' ? 'إرجاع' : 'استبعاد'))); })) : h('div', { class: 'empty' }, 'لم تصل مواد لهذا المشروع بعد.'))),
    h('div', {}, h('section', { class: 'panel' }, h('h2', {}, 'البيانات'), h('dl', { class: 'facts' }, [['الاسم', p.customer], ['الهاتف', p.phone], ['الدولة', p.country], ['المقاول', p.contractor], ['الموظف', p.employee], ['تاريخ الطلب', date(p.ordered)], ['الاستلام', date(p.received, true)], ['اعتماد المواد', date(p.approvedAt, true)], ['انتهاء المونتاج', date(p.edited, true)], ['جاهز منذ', date(p.ready, true)], ['التسليم', date(p.delivered, true)], ['مرجع التسليم', p.deliveryRef], ['المواد الأصلية', p.raw && link(p.raw, 'فتح المجلد')]].filter(x => x[1]).map(([a, b]) => [h('dt', {}, a), h('dd', {}, b)]))),
      h('section', { class: 'panel' }, h('h2', {}, 'الموقع'), p.lat == null ? 'غير موجود. يلزم قبل التسليم.' : [link(p.maps, `المشروع ${p.id} على Google Maps`), h('div', { class: 'ltr muted' }, `${p.lat}, ${p.lng}`), p.duplicateOf && h('p', {}, `يبعد ${Math.round(p.duplicateMeters)} متر عن المشروع ${p.duplicateOf}. `, p.locationOk ? 'تم اعتماده.' : 'يلزم اعتماده.')]),
      can('staff') && h('section', { class: 'panel' }, h('h2', {}, 'ملاحظات الفريق'), note, h('button', { class: 'btn plain', style: 'margin-top:8px', onclick: run(() => api('POST', `/api/projects/${product}/${id}/note`, { note: note.value }), 'حُفظت الملاحظة') }, 'حفظ الملاحظة')),
      h('section', { class: 'panel' }, h('h2', {}, 'سجل المشروع'), h('table', {}, h('tbody', {}, p.log.slice(0, 30).map(l => h('tr', {}, h('td', {}, logText(l.action), l.error && h('small', { style: 'color:var(--red)' }, l.error), h('small', {}, `${date(l.at, true)}، ${actor(l.actor)}`))))))))));
  if (working.length) timer = setInterval(() => { if (!el.querySelector('form') && ![...el.querySelectorAll('video')].some(v => !v.paused)) route(); }, 10000);
}

// ---- Manual review ----
const KIND = { missing_id: 'مواد بدون رقم', unknown_project: 'رقم غير موجود في الجدول', duplicate_project: 'رقم مكرر في الجدول', duplicate_location: 'موقع قريب من مشروع آخر', missing_gps: 'الموقع ناقص', missing_certificate: 'شهادة الوقف ناقصة', inspection: 'نتيجة الفحص', template: 'اعتماد أول فيديو', delivery_problem: 'تأكيد تسليم', job_failed: 'خطوة متوقفة', failed_message: 'رسالة لم تُعالج', unknown_sender: 'رقم غير مسجل', late_media: 'مواد وصلت متأخرة', workflow_error: 'خطأ في n8n' };
async function reviews(el) {
  const list = await api('GET', '/api/reviews'); badge.hidden = !list.length; badge.textContent = list.length;
  fill(el, h('div', { class: 'head' }, h('h1', {}, 'تحتاج قراراً')), list.length ? list.map(r => {
    const host = h('div'), send = async (a, b) => { await api('POST', `/api/reviews/${r.id}/${a}`, b); await reviews(el); }, tools = [];
    if (['missing_id', 'unknown_project', 'duplicate_project'].includes(r.kind) && r.submissionId) { const i = h('input', { value: r.projectId ?? '', inputmode: 'numeric', 'aria-label': 'رقم المشروع', style: 'width:140px' }), s = select([['', 'حسب الجدول'], ...me.products.filter(p => p.enabled).map(p => [p.id, p.name])], r.product, { 'aria-label': 'المنتج' }); tools.push(h('form', { class: 'row', onsubmit: run(() => send('assign', { projectId: i.value, product: s.value }), 'تم الربط') }, i, s, h('button', { class: 'btn' }, ACT.assign))); }
    if (r.kind === 'unknown_sender') { const i = h('input', { value: r.name ?? '', 'aria-label': 'الاسم' }); tools.push(h('form', { class: 'row', onsubmit: run(() => send('add_employee', { name: i.value }), 'تمت الإضافة، وستُعالج رسائله') }, i, h('button', { class: 'btn' }, ACT.add_employee))); }
    const acts = { inspection: ['approve', 'reject', 'reinspect'], duplicate_location: ['approve_location', 'reject_location'], template: ['approve_video', 'edit_again'], missing_gps: ['set_location'], late_media: ['reinspect', 'dismiss'], delivery_problem: r.projectId && r.reason !== 'unknown' ? ['deliver', 'dismiss'] : ['dismiss'], job_failed: ['retry', 'dismiss'], failed_message: ['retry', 'dismiss'] }[r.kind] ?? ['dismiss'];
    return h('article', { class: 'panel review' }, h('div', { class: 'row' }, h('h2', {}, KIND[r.kind] ?? r.kind), r.projectId && r.product && r.kind !== 'unknown_project' && r.reason !== 'unknown' && h('a', { href: `#p/${r.product}/${r.projectId}` }, `فتح المشروع ${r.projectId}`)), h('small', {}, date(r.created, true)), h('p', {}, r.message), r.others && h('p', {}, link(r.url, 'هذا الموقع'), ' ', r.others.map(o => [link(o.url, `المشروع ${o.id} (${o.meters} م)`), ' '])), r.kind === 'missing_certificate' && can('staff') && h('p', {}, h('a', { href: `#upload/${r.product}/${r.projectId}` }, 'رفع الشهادة')),
      r.files?.length > 0 && h('div', { class: 'files', style: 'margin-bottom:12px' }, r.files.map(f => h('div', { class: 'file' }, preview(f)))), can('manager') ? h('div', { class: 'row' }, tools, buttons(acts, host, send)) : h('span', { class: 'muted' }, 'القرار للمدير.'), host);
  }) : h('div', { class: 'panel empty' }, 'لا يوجد شيء ينتظر قراراً.'));
}

// ---- Upload ----
async function upload(el, product, id) {
  const files = [], products = me.products.filter(p => p.enabled), s = select(products.map(p => [p.id, p.name]), product ?? products[0]?.id), pid = h('input', { value: id ?? '', required: true, inputmode: 'numeric' }), loc = h('input', { class: 'ltr', placeholder: 'https://maps.app.goo.gl/...' }), pick = h('input', { type: 'file', multiple: true, accept: 'video/*,image/*', hidden: true }), cert = h('input', { type: 'file', accept: 'application/pdf,image/*' }), list = h('div', { class: 'muted', style: 'margin:10px 0' }), bar = h('progress', { max: 1, value: 0, hidden: true });
  const add = fs => { for (const f of fs) if (!files.some(x => x.name === f.name && x.size === f.size)) files.push(f); list.textContent = files.length ? `${files.length} ملف، ${(files.reduce((a, f) => a + f.size, 0) / 1e6).toFixed(0)} MB` : ''; };
  const drop = h('div', { class: 'drop', role: 'button', tabindex: 0, onclick: () => pick.click(), onkeydown: e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick.click(); } }, ondragover: e => { e.preventDefault(); drop.classList.add('over'); }, ondragleave: () => drop.classList.remove('over'), ondrop: e => { e.preventDefault(); drop.classList.remove('over'); add(e.dataTransfer.files); } }, 'اسحب الفيديوهات والصور إلى هنا أو اضغط لاختيارها'); pick.addEventListener('change', () => { add(pick.files); pick.value = ''; });
  let current; const sent = new Set();
  fill(el, h('h1', { style: 'margin-bottom:18px' }, 'رفع مواد مشروع'), h('form', { class: 'panel', onsubmit: run(async () => {
    const all = [...files.map(f => [f, 0]), ...[...cert.files].map(f => [f, 1])]; bar.hidden = false;
    if (!current) { const place = loc.value.trim(); if (/goo\.gl/.test(place)) throw new Error('افتح الرابط المختصر في المتصفح ثم انسخ الرابط الكامل، أو أدخل الإحداثيات.'); current = (await api('POST', '/api/uploads', { product: s.value, projectId: pid.value.trim(), location: place })).id; }
    for (const [i, [f, c]] of all.entries()) { if (!sent.has(f)) { list.textContent = `يُرفع ${i + 1} من ${all.length}: ${f.name}`; await api('PUT', `/api/uploads/${current}/files?name=${encodeURIComponent(f.name)}&certificate=${c}`, f); sent.add(f); } bar.value = (i + 1) / all.length; }
    await api('POST', `/api/uploads/${current}/finish`); location.hash = `p/${s.value}/${pid.value.trim()}`;
  }, 'اكتمل الرفع وبدأ الفحص') }, h('div', { class: 'form' }, field('المنتج', s), field('رقم المشروع', pid), field('الموقع (رابط أو إحداثيات)', loc), field('شهادة الوقف (PDF أو صورة)', cert), h('div', { class: 'wide' }, drop, pick, list, bar)), h('button', { class: 'btn' }, 'رفع المواد')));
}

// ---- Reports ----
async function reports(el) {
  const load = async () => {
    const s = await api('GET', '/api/summary?' + query({ status: '', page: 0 })), a = s.averages, box = (v, t) => h('div', {}, h('b', {}, hours(v.hours)), h('span', {}, t, h('br'), h('small', {}, `من ${v.n} مشروع`))), max = Math.max(1, ...s.delays.map(d => d.n)), months = new Map(); for (const m of s.months) months.set(m.month, (months.get(m.month) ?? 0) + m.n);
    fill(el, h('h1', { style: 'margin-bottom:18px' }, 'التقارير'), filters(s, load), h('section', { class: 'panel' }, h('h2', {}, 'متوسط المدة'), h('div', { class: 'averages' }, box(a.approval, 'من الاستلام إلى اعتماد المواد'), box(a.editing, 'المونتاج'), box(a.delivery, 'من الجاهزية إلى التسليم'), box(a.total, 'من الاستلام إلى التسليم'))),
      h('section', { class: 'panel' }, h('h2', {}, 'المشاريع المسلّمة شهرياً'), months.size ? bars([...months].slice(-12)) : h('div', { class: 'empty' }, 'لا توجد مشاريع مسلّمة بعد.')),
      h('section', { class: 'panel' }, h('h2', {}, 'المشاريع المتأخرة حسب المرحلة'), s.delays.length ? h('div', { class: 'hbar' }, s.delays.map(d => [h('span', {}, d.label), h('span', { title: `${d.label}: ${d.n}` }, h('i', { style: `width:${d.n / max * 80}%` }), h('b', {}, d.n))])) : h('div', { class: 'empty' }, 'لا توجد مشاريع متأخرة.')));
  }; await load();
}
function bars(data) {
  const W = 1000, H = 260, b = 30, top = 24, step = W / data.length, w = Math.min(56, step * 0.6), max = Math.max(...data.map(d => d[1])), tip = h('div', { class: 'tip', hidden: true }), name = m => new Intl.DateTimeFormat('ar-u-nu-latn', { month: 'short', year: '2-digit' }).format(new Date(m + '-15'));
  const svg = h('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': 'عدد المشاريع المسلّمة في كل شهر' }, h('line', { x1: 0, x2: W, y1: H - b, y2: H - b, stroke: '#d3e0ea' }), data.map(([m, n], i) => {
    const x = W - step * (i + 0.5), y = H - b - n / max * (H - b - top);   // time runs right to left, like the text
    return h('g', { tabindex: 0, 'aria-label': `${name(m)}: ${n}`, onpointerenter: show, onfocus: show, onpointerleave: () => { tip.hidden = true; }, onblur: () => { tip.hidden = true; } }, h('rect', { x: x - step / 2, y: 0, width: step, height: H - b, fill: 'transparent' }), h('rect', { x: x - w / 2, y, width: w, height: H - b - y, rx: 4, fill: '#1b6db5' }), h('rect', { x: x - w / 2, y: Math.max(y, H - b - 4), width: w, height: Math.min(4, H - b - y), fill: '#1b6db5' }), (n === max || i === data.length - 1) && h('text', { x, y: y - 7, 'text-anchor': 'middle', 'font-size': 17, 'font-weight': 700, fill: '#12324d' }, n), h('text', { x, y: H - 8, 'text-anchor': 'middle', 'font-size': 15, fill: '#55708a' }, name(m)));
    function show() { tip.hidden = false; tip.textContent = `${name(m)}: ${n} مشروع`; tip.style.right = `${(W - x) / W * 100}%`; tip.style.top = `${y / H * 100}%`; }
  })); return h('div', { class: 'chart' }, svg, tip, h('details', {}, h('summary', { class: 'muted' }, 'عرض كجدول'), h('table', {}, h('tbody', {}, data.map(([m, n]) => h('tr', {}, h('td', {}, name(m)), h('td', {}, n)))))));
}

// ---- Activity ----
async function activity(el) {
  let errors = false; const load = async () => {
    const [log, out] = await Promise.all([api('GET', `/api/activity${errors ? '?errors=1' : ''}`), can('manager') ? api('GET', '/api/outbox') : []]);
    fill(el, h('div', { class: 'head' }, h('h1', {}, 'السجل'), h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: errors, onchange: e => { errors = e.target.checked; load(); } }), 'الأخطاء فقط')),
      out.length > 0 && h('section', { class: 'panel' }, h('h2', {}, `رسائل واتساب لم تُرسل (${out.length})`), h('div', { class: 'scroll' }, h('table', {}, h('tbody', {}, out.slice(0, 30).map(o => h('tr', {}, h('td', {}, o.name ?? o.recipient, h('small', {}, date(o.created, true))), h('td', {}, o.body, h('small', {}, o.status === 'waiting' ? 'تُرسل عندما يراسل هذا الشخص الرقم' : o.status === 'cancelled' ? 'ألغيت' : o.error ?? 'بانتظار الإرسال')), h('td', {}, o.status !== 'cancelled' && h('div', { class: 'row' }, h('button', { class: 'btn plain', onclick: run(async () => { await api('POST', `/api/outbox/${o.id}/retry`); await load(); }) }, 'إعادة'), h('button', { class: 'btn plain', onclick: run(async () => { await api('POST', `/api/outbox/${o.id}/cancel`); await load(); }) }, 'إلغاء'))))))))),
      h('div', { class: 'scroll' }, h('table', {}, h('thead', {}, h('tr', {}, ['الوقت', 'المشروع', 'العملية', 'النتيجة', 'المنفذ'].map(x => h('th', {}, x)))), h('tbody', {}, log.map(l => h('tr', {}, h('td', {}, date(l.at, true)), h('td', { class: 'id' }, l.id && l.product && l.product !== 'any' ? h('a', { href: `#p/${l.product}/${l.id}` }, l.id) : l.id ?? ''), h('td', {}, logText(l.action), l.error && h('small', { style: 'color:var(--red)' }, l.error), h('small', {}, l.workflow)), h('td', {}, h('span', { class: `tag ${{ error: 'bad', rejected: 'bad', review: 'hold', ok: 'good' }[l.result] ?? 'idle'}` }, { ok: 'تم', error: 'خطأ', review: 'مراجعة', rejected: 'مرفوض', skipped: 'مكرر' }[l.result] ?? l.result)), h('td', {}, actor(l.actor))))))));
  }; await load();
}
start().catch(e => toast(e.message, true));
