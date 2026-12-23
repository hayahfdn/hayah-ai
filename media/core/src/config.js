import crypto from 'node:crypto';
import fs from 'node:fs';
import { all, get, run, audit } from './db.js';
import { now } from './util.js';

const STAGES_WELL = [
  { id: 'arrival', ar: 'الوصول إلى الموقع بالأدوات', en: 'Arrival at the site with the tools and pipes, before digging', required: true },
  { id: 'first_strike', ar: 'أول ضربة في الأرض', en: 'The first strike or start of digging in dry ground', required: true },
  { id: 'drilling', ar: 'الحفر العميق', en: 'Deep drilling with pipes or drilling tools, usually with muddy water', required: true },
  { id: 'water_out', ar: 'خروج الماء من الأرض', en: 'Water first coming out of the ground through the pipe or pump, before the concrete base exists', required: true },
  { id: 'pump_bricks', ar: 'تركيب المضخة وبناء جسم البئر', en: 'Fitting the pump and building the well body with bricks', required: true },
  { id: 'cement', ar: 'طبقة الإسمنت', en: 'Unpainted cement or plaster layer on the well base', required: true },
  { id: 'paint_plaque', ar: 'الدهان وتركيب اللوحة', en: 'Finished painted base with the plaque placed', required: true },
  { id: 'dua', ar: 'الدعاء', en: 'People, usually children, with raised or cupped hands praying around the finished well', required: true },
  { id: 'opening', ar: 'الافتتاح وفرحة الأهالي', en: 'People using and enjoying the water from the finished well', required: true },
];

const product = (name, folder, extra) => ({
  name, folder, enabled: false, idPattern: '\\d{3,6}', words: [], nameHeaders: [], tabPattern: '', stages: [],
  channels: { intake: '', ready: '', delivered: '' },   // names shown to staff
  groupIds: { intake: '', ready: '', delivered: '' },   // provider ids, used only if group support is available
  notify: { managers: [], ready: [] },                  // phone numbers, international format, digits only
  requireGps: true, requireCertificate: true, template: 'default', ...extra });

export const DEFAULTS = {
  business: { timezone: 'Asia/Amman', publicUrl: process.env.HAYAH_URL && process.env.PUBLIC_URL ? `${process.env.PUBLIC_URL}${process.env.BASE_PATH || '/studio'}` : '', language: 'ar' },
  products: {
    wells: product('الآبار', '01 - فيديوهات الآبار', { enabled: true, words: ['بئر', 'آبار', 'ابار', 'well'], nameHeaders: ['اسم البئر'], tab: 'Wells', stages: STAGES_WELL,
      channels: { intake: 'آبار جاهزة للمونتاج', ready: 'آبار جاهزة للتسليم', delivered: 'آبار تم تسليمها' } }),
    water: product('سقيا الماء', '02 - فيديوهات سقيا الماء', { words: ['سقيا', 'water'], nameHeaders: ['اسم السقيا'], tab: 'Water Supply' }),
    sacrifices: product('الذبائح', '03 - فيديوهات الذبائح', { words: ['ذبيحة', 'ذبائح', 'أضحية', 'اضحية', 'أضاحي', 'sacrifice'], nameHeaders: ['اسم الأضحية', 'اسم الذبيحة'], tab: 'Sacrifices' }),
  },
  whatsapp: { provider: 'cloud', displayNumber: '', phoneNumberId: process.env.WHATSAPP_PHONE_ID || '', apiVersion: 'v24.0', language: 'ar', templates: { alert: '', ready: '' } },
  intake: { quietMinutes: 5, doneWords: ['تم', 'انتهى', 'done'], deliveredWords: ['تم التسليم', 'تم تسليم', 'سلمت', 'delivered'], certificateWords: ['شهادة', 'certificate'], maxFileMb: 1024 },
  sheets: { sourceId: '', systemId: '', writeSource: false, excludeTabs: ['cliq'],
    headers: { id: ['الرقم', 'Project ID'], ordered: ['تاريخ الطلب'], received: ['تاريخ الاستلام', 'Received Date'], delivered: ['تاريخ التسليم', 'Delivery Date'], contractor: ['المقاول'], phone: ['رقم الهاتف', 'الهاتف', 'Phone Number'], country: ['الدولة', 'Country'], customer: ['Customer Name'] },
    contractorCountry: { pak: 'باكستان', nep: 'نيبال', india: 'الهند', bang: 'بنغلاديش', tz: 'تنزانيا', 'تنزانيا': 'تنزانيا', 'نيبال': 'نيبال' } },
  drive: { rootName: 'HAYAH FOUNDATION', rootId: '', keepLocalDays: 30 },
  maps: { duplicateMeters: 50 },
  ai: { model: 'claude-opus-5-6', effort: 'medium', maxImages: 100, framesPerVideo: 4, photoSize: 900, frameSize: 640, minConfidence: 0.7, nameCheck: true },
  overdue: { receivedToReadyHours: 72, readyToDeliveredHours: 48 },
  notifications: { enabled: true, confirmReceipt: true, sendVideoOnWhatsapp: true },
  jobs: { maxAttempts: 5, leaseMinutes: 45 },
  templates: { default: { version: 1, approvedVersion: 0, width: 1080, height: 1920, fps: 30, crf: 20, preset: 'veryfast', transition: 0.5,
    hookSeconds: 2, introSeconds: 9, outroSeconds: 9, clipSeconds: 4.5, photoSeconds: 2.5, maxPhotos: 5, maxOpeningClips: 5,
    logoWidth: 120, logoMargin: 28, blue: '#1b6db5', gold: '#a8792b', background: ['#eaf4fc', '#ffffff'],
    slogan: 'حياة.. لك أجرٌ ولهم حياة', introLead: 'تم إنشاء هذا البئر في دولة {country}', introDeceased: 'عن:', introGift: 'إهداءً إلى:', introProject: 'مشروع رقم {id} - تنفيذ مؤسسة حياة',
    outroPhone: '+44 7350 295849', outroSite: 'hayahfoundation.com', outroCountries: 'باكستان، بنغلاديش، نيبال، الهند، كينيا، سريلانكا، تشاد، أوغندا، النيجر، تنزانيا، مالاوي', outroButton: 'ابدأ مشروعك الآن',
    guidelines: 'Use one project only. Keep the stages in construction order. Never trim the dua. The hook is the most joyful 2 seconds of water or happiness from the opening. Prefer steady, sharp, well lit parts and avoid the first and last half second of a clip.' } },
};
// Templates for the other products start as copies and are approved separately.
DEFAULTS.templates.wells = structuredClone(DEFAULTS.templates.default);
DEFAULTS.templates.water = { ...structuredClone(DEFAULTS.templates.default), introLead: 'تم تنفيذ سقيا الماء في دولة {country}' };
DEFAULTS.templates.sacrifices = { ...structuredClone(DEFAULTS.templates.default), introLead: 'تم تنفيذ هذه الذبيحة في دولة {country}' };
delete DEFAULTS.templates.default;
for (const k of Object.keys(DEFAULTS.products)) DEFAULTS.products[k].template = k;

const isObj = v => v && typeof v === 'object' && !Array.isArray(v);
export function merge(a, b) {
  if (!isObj(a) || !isObj(b)) return b === undefined ? a : b;
  const o = { ...a }; for (const k of Object.keys(b)) if (!['__proto__', 'constructor', 'prototype'].includes(k)) o[k] = merge(a[k], b[k]); return o;
}
let cached;
export function config() {
  if (!cached) { const s = {}; for (const r of all('SELECT key, value FROM settings')) s[r.key] = JSON.parse(r.value); cached = merge(DEFAULTS, s); }
  return cached;
}
export const productConfig = p => { const c = config().products[p]; if (!c) throw new Error(`Unknown product ${p}`); return c; };

export function validateConfig(c) {
  const e = [];
  try { new Intl.DateTimeFormat('en', { timeZone: c.business.timezone }); } catch { e.push('المنطقة الزمنية غير صحيحة'); }
  if (!(c.maps.duplicateMeters >= 0 && c.maps.duplicateMeters <= 5000)) e.push('مسافة التكرار يجب أن تكون بين 0 و5000 متر');
  if (!(c.intake.quietMinutes >= 0)) e.push('مدة الانتظار غير صحيحة');
  for (const [k, p] of Object.entries(c.products)) {
    try { new RegExp(p.idPattern); if (p.tabPattern) new RegExp(p.tabPattern); } catch { e.push(`نمط غير صحيح في ${k}`); }
    if (!Array.isArray(p.stages) || p.stages.some(s => !/^[a-z0-9_]+$/.test(s.id ?? '') || !s.ar)) e.push(`كل مرحلة في ${p.name} تحتاج معرّفاً إنجليزياً واسماً عربياً`);
    else if (new Set(p.stages.map(s => s.id)).size !== p.stages.length) e.push(`معرّف مرحلة مكرر في ${p.name}`);
    if (p.enabled && !p.stages.some(s => s.required)) e.push(`لا يمكن تفعيل ${p.name} قبل تحديد المراحل المطلوبة`);
    if (!c.templates[p.template]) e.push(`قالب ${p.name} غير موجود`);
    for (const n of [...p.notify.managers, ...p.notify.ready]) if (!/^\d{8,15}$/.test(n)) e.push(`رقم غير صحيح: ${n}`);
  }
  for (const [k, t] of Object.entries(c.templates)) if (!(t.width % 2 === 0 && t.height % 2 === 0 && t.width >= 240 && t.width <= 2160 && t.height >= 240 && t.height <= 3840 && t.fps >= 10 && t.fps <= 60)) e.push(`مقاس القالب ${k} غير صحيح`);
  return e;
}
export function saveConfig(patch, by) {
  const before = config(), next = merge(before, patch);
  for (const k of Object.keys(patch)) if (!(k in DEFAULTS)) throw new Error(`Unknown setting ${k}`);
  const errors = validateConfig(next); if (errors.length) throw Object.assign(new Error(errors.join('، ')), { status: 400 });
  // Any visual change to a template needs a new approval.
  for (const [k, t] of Object.entries(next.templates)) {
    const strip = x => JSON.stringify({ ...x, version: 0, approvedVersion: 0 });
    const old = before.templates[k];
    if (old) next.templates[k] = { ...t, version: old.version + (strip(old) !== strip(t) ? 1 : 0), approvedVersion: old.approvedVersion };   // approval is never set from the settings form
  }
  for (const k of new Set([...Object.keys(patch), 'templates']))
    run('INSERT INTO settings(key,value,updated_at,updated_by) VALUES(?,?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at, updated_by=excluded.updated_by', k, JSON.stringify(next[k]), now(), by);
  cached = null;
  audit({ workflow: 'settings', action: `settings changed: ${Object.keys(patch).join(', ')}`, actor: by });
  return config();
}
/** A new music file, logo or outro changes the look, so it also needs approval. */
export function bumpTemplate(name, by) { const t = config().templates[name]; cached = null; run('INSERT INTO settings(key,value,updated_at,updated_by) VALUES(?,?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', 'templates', JSON.stringify({ ...config().templates, [name]: { ...t, version: t.version + 1 } }), now(), by); cached = null; }
export function approveTemplate(name, version, by) {
  const t = config().templates[name]; if (version !== t.version) return false;
  run('INSERT INTO settings(key,value,updated_at,updated_by) VALUES(?,?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', 'templates', JSON.stringify({ ...config().templates, [name]: { ...t, approvedVersion: version, approvedBy: by } }), now(), by);
  cached = null; audit({ workflow: 'WF-10', action: `template ${name} v${version} approved`, actor: by }); return true;
}

// Secrets: environment first, then values typed in the admin panel (encrypted with MASTER_KEY, never shown again).
export const SECRET_NAMES = ['ANTHROPIC_API_KEY', 'WHATSAPP_TOKEN', 'WHATSAPP_APP_SECRET', 'WHATSAPP_VERIFY_TOKEN', 'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'GOOGLE_REFRESH_TOKEN'];
const key = () => { const m = process.env.MASTER_KEY || ''; if (m.length < 32) throw new Error('MASTER_KEY must be set (32+ characters)'); return crypto.createHash('sha256').update(m).digest(); };
/** Inside the HAYAH system the Google account it already uses (a file in its secrets folder) is used here too. */
function googleFile(name) {
  const f = process.env.GOOGLE_TOKEN_FILE, field = { GOOGLE_CLIENT_ID: 'client_id', GOOGLE_CLIENT_SECRET: 'client_secret', GOOGLE_REFRESH_TOKEN: 'refresh_token' }[name];
  if (!f || !field || !fs.existsSync(f)) return '';
  try { return JSON.parse(fs.readFileSync(f, 'utf8'))[field] ?? ''; } catch { return ''; }
}
export function secret(name) {
  if (process.env[name]) return process.env[name];
  const shared = googleFile(name); if (shared) return shared;
  const r = get('SELECT value FROM secrets WHERE key=?', name); if (!r) return '';
  const b = Buffer.from(r.value, 'base64'), d = crypto.createDecipheriv('aes-256-gcm', key(), b.subarray(0, 12));
  d.setAuthTag(b.subarray(12, 28)); return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString();
}
export function setSecret(name, value, by) {
  if (!SECRET_NAMES.includes(name)) throw Object.assign(new Error('Unknown secret'), { status: 400 });
  if (!value) run('DELETE FROM secrets WHERE key=?', name);
  else {
    const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', key(), iv), d = Buffer.concat([c.update(value), c.final()]);
    run('INSERT INTO secrets(key,value,updated_at,updated_by) VALUES(?,?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at, updated_by=excluded.updated_by', name, Buffer.concat([iv, c.getAuthTag(), d]).toString('base64'), now(), by);
  }
  audit({ workflow: 'settings', action: `credential ${name} ${value ? 'changed' : 'removed'}`, actor: by });
}
export const secretStatus = () => Object.fromEntries(SECRET_NAMES.map(n => [n, process.env[n] || googleFile(n) ? 'server' : get('SELECT 1 x FROM secrets WHERE key=?', n) ? 'panel' : 'missing']));
