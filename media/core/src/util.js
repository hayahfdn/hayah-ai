import crypto from 'node:crypto';

export const now = () => new Date().toISOString();
export const uid = (p = '') => p + crypto.randomBytes(9).toString('base64url');
export const sleep = ms => new Promise(r => setTimeout(r, ms));

/** Error that must not be retried automatically. */
export class PermanentError extends Error {}
export class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }

const ARABIC = '٠١٢٣٤٥٦٧٨٩', PERSIAN = '۰۱۲۳۴۵۶۷۸۹';
export const latinDigits = s => String(s ?? '').replace(/[٠-٩]/g, d => ARABIC.indexOf(d)).replace(/[۰-۹]/g, d => PERSIAN.indexOf(d));

/** Canonical Project ID: digits only, no leading zeros, and "1620.0" from spreadsheets becomes "1620". */
export function canonicalId(v) {
  const s = latinDigits(v).trim().replace(/\.0+$/, '');
  return /^\d{1,9}$/.test(s) ? String(Number(s)) : '';
}

/** Every distinct Project ID candidate in free text. Links, coordinates, dates and phone numbers are ignored. */
export function findProjectIds(text, pattern = '\\d{3,6}') {
  let t = latinDigits(text)
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/[-+]?\d{1,3}\.\d{3,}/g, ' ')
    .replace(/\b\d{1,4}[\/\\-]\d{1,2}[\/\\-]\d{1,4}\b/g, ' ')
    .replace(/\b\d{1,2}:\d{2}(:\d{2})?\b/g, ' ')
    .replace(/\+?\d[\d ()-]{8,}\d/g, ' ');
  const re = new RegExp(`(?<![\\d.])(${pattern})(?![\\d.]*\\d)`, 'g');
  return [...new Set([...t.matchAll(re)].map(m => String(Number(m[1]))))];
}

export function validCoords(lat, lng) {
  lat = Number(lat); lng = Number(lng);
  return Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && !(lat === 0 && lng === 0);
}

/** Coordinates from a Google Maps link or a plain "lat, lng" pair. */
export function findCoords(text) {
  let t = latinDigits(text);
  try { t = decodeURIComponent(t); } catch { /* not encoded */ }
  for (const re of [/!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/, /[?&](?:q|query|ll|destination)=(-?\d+\.\d+)[, +]+(-?\d+\.\d+)/, /@(-?\d+\.\d+),(-?\d+\.\d+)/, /(-?\d{1,2}\.\d{3,})\s*[,،\s]\s*(-?\d{1,3}\.\d{3,})/]) {
    const m = t.match(re);
    if (m && validCoords(m[1], m[2])) return { lat: Number(m[1]), lng: Number(m[2]) };
  }
  return null;
}

export function distanceMeters(a, b) {
  const r = Math.PI / 180, dLat = (b.lat - a.lat) * r, dLng = (b.lng - a.lng) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371008.8 * Math.asin(Math.min(1, Math.sqrt(h)));
}

export const mapsUrl = (lat, lng) => `https://www.google.com/maps/search/?api=1&query=${lat},${lng}`;

/** Local "YYYY-MM-DD HH:mm:ss" in the business timezone. */
export function localTime(iso, tz) {
  if (!iso) return '';
  return new Intl.DateTimeFormat('sv-SE', { timeZone: tz, dateStyle: 'short', timeStyle: 'medium' }).format(new Date(iso));
}

/** Dates typed by people in the existing workbook: serial numbers, ISO, D/M/Y and D\M\Y. */
export function parseSheetDate(v) {
  if (v === '' || v == null) return null;
  if (typeof v === 'number' && v > 20000 && v < 80000) return new Date(Math.round((v - 25569) * 86400000)).toISOString();
  const s = latinDigits(v).trim();
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
  let p = m && [m[1], m[2], m[3], m[4], m[5], m[6]];
  if (!p && (m = s.match(/^(\d{1,2})[\/\\.-](\d{1,2})[\/\\.-](\d{4})/))) p = [m[3], m[2], m[1]];
  if (!p) return null;
  const [y, mo, d, h = 0, mi = 0, se = 0] = p.map(x => Number(x ?? 0));
  const dt = new Date(Date.UTC(y, mo - 1, d, h, mi, se));
  return dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d ? dt.toISOString() : null;
}

/** Arabic name comparison that ignores diacritics, letter variants, honorifics and word order. */
export function nameSimilarity(a, b) {
  const drop = new Set(['و', 'الحاج', 'الحاجه', 'المرحوم', 'المرحومه', 'رحمه', 'رحمها', 'رحمهم', 'رحمهما', 'الله', 'بئر', 'عن', 'روح']);
  const words = s => new Set(String(s ?? '').normalize('NFKD').replace(/[\u064B-\u065F\u0670\u0640]/g, '').replace(/[أإآٱ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه')
    .toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(w => w && !drop.has(w)).map(w => w.length > 3 && w.startsWith('و') ? w.slice(1) : w));
  const A = words(a), B = words(b);
  if (!A.size || !B.size) return null;
  let hit = 0; for (const w of A) if (B.has(w)) hit++;
  return hit / Math.min(A.size, B.size);
}

/** fetch with timeout and retries for rate limits and temporary failures. Non-2xx answers throw. */
export async function request(url, { retries = 4, timeout = 60000, label = 'request', idempotent = true, okStatus = [], ...opt } = {}) {
  for (let i = 0; ; i++) {
    let res, err;
    try { res = await fetch(url, { ...opt, body: typeof opt.body === 'function' ? opt.body() : opt.body, signal: AbortSignal.timeout(timeout) }); } catch (e) { err = e; }
    if (res && (res.ok || okStatus.includes(res.status))) return res;
    // A request that may already have taken effect is only repeated when the server says it did not process it.
    const temporary = res ? res.status === 429 || (res.status >= 500 && (idempotent || res.status === 503)) : idempotent;
    if (temporary && i < retries) {
      const after = Number(res?.headers.get('retry-after'));
      await res?.body?.cancel().catch(() => {});
      await sleep(after > 0 ? Math.min(after, 60) * 1000 : Math.min(500 * 2 ** i, 15000) * (0.75 + Math.random() / 2));
      continue;
    }
    if (err) throw new Error(`${label}: ${err.cause?.code || err.name}: ${err.message}`);
    const body = (await res.text().catch(() => '')).slice(0, 400);
    const e = new (res.status >= 400 && res.status < 500 && res.status !== 429 && res.status !== 408 ? PermanentError : Error)(`${label}: HTTP ${res.status} ${body}`);
    e.status = res.status; throw e;
  }
}

const locks = new Map();
/** Runs fn alone for a key, so parallel jobs never create the same folder or row twice. */
export async function exclusive(key, fn) {
  const prev = locks.get(key) ?? Promise.resolve();
  const p = prev.catch(() => {}).then(fn);
  locks.set(key, p);
  try { return await p; } finally { if (locks.get(key) === p) locks.delete(key); }
}
