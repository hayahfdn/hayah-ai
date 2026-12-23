import fs from 'node:fs';
import { config, secret } from './config.js';
import { get, insert, run } from './db.js';
import { request, exclusive, PermanentError } from './util.js';

const SHEETS = () => process.env.GOOGLE_SHEETS_BASE || 'https://sheets.googleapis.com';
const DRIVE = () => process.env.GOOGLE_DRIVE_BASE || 'https://www.googleapis.com';
const TOKEN = () => process.env.GOOGLE_TOKEN_URL || 'https://oauth2.googleapis.com/token';
export const SCOPES = 'https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/spreadsheets';
export const connected = () => Boolean(secret('GOOGLE_CLIENT_ID') && secret('GOOGLE_CLIENT_SECRET') && secret('GOOGLE_REFRESH_TOKEN'));

let token = { value: '', until: 0, from: '' };
async function accessToken() {
  if (!connected()) throw new PermanentError('Google is not connected');
  const refresh = secret('GOOGLE_REFRESH_TOKEN');
  if (token.until > Date.now() + 60000 && token.from === refresh) return token.value;
  return exclusive('google-token', async () => {
    if (token.until > Date.now() + 60000 && token.from === refresh) return token.value;
    const r = await request(TOKEN(), { method: 'POST', label: 'Google sign-in', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'refresh_token', client_id: secret('GOOGLE_CLIENT_ID'), client_secret: secret('GOOGLE_CLIENT_SECRET'), refresh_token: refresh }).toString() });
    const j = await r.json(); token = { value: j.access_token, until: Date.now() + j.expires_in * 1000, from: refresh }; return token.value;
  });
}
async function api(url, { json, headers, ...opt } = {}) {
  return request(url, { label: 'Google', ...opt, headers: { authorization: `Bearer ${await accessToken()}`, ...(json ? { 'content-type': 'application/json' } : {}), ...headers }, body: json ? JSON.stringify(json) : opt.body });
}
const tabRange = (tab, cells = '') => encodeURIComponent(`'${tab.replace(/'/g, "''")}'${cells ? '!' + cells : ''}`);
export const columnName = i => { let s = ''; for (i++; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + (i - 1) % 26) + s; return s; };

export const sheets = {
  async tabs(id) { const j = await (await api(`${SHEETS()}/v4/spreadsheets/${id}?fields=properties.title,sheets.properties(title,hidden)`)).json(); return j.sheets.map(s => s.properties.title); },
  async read(id, tab, cells = 'A:AZ') { const j = await (await api(`${SHEETS()}/v4/spreadsheets/${id}/values/${tabRange(tab, cells)}?valueRenderOption=UNFORMATTED_VALUE&dateTimeRenderOption=SERIAL_NUMBER`)).json(); return j.values ?? []; },
  async write(id, tab, cell, rows, input = 'RAW') { await api(`${SHEETS()}/v4/spreadsheets/${id}/values/${tabRange(tab, cell)}?valueInputOption=${input}`, { method: 'PUT', json: { values: rows } }); },
  async append(id, tab, rows) { await api(`${SHEETS()}/v4/spreadsheets/${id}/values/${tabRange(tab, 'A1')}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`, { method: 'POST', json: { values: rows }, idempotent: false }); },
  async addTabs(id, titles) { await api(`${SHEETS()}/v4/spreadsheets/${id}:batchUpdate`, { method: 'POST', idempotent: false, json: { requests: titles.map(title => ({ addSheet: { properties: { title, gridProperties: { frozenRowCount: 1 }, rightToLeft: false } } })) } }); },
  async create(title, tabs) { const j = await (await api(`${SHEETS()}/v4/spreadsheets`, { method: 'POST', idempotent: false, json: { properties: { title }, sheets: tabs.map(t => ({ properties: { title: t, gridProperties: { frozenRowCount: 1 } } })) } })).json(); return { id: j.spreadsheetId, url: j.spreadsheetUrl }; },
};

const esc = s => String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
const FIELDS = 'id,name,size,webViewLink,appProperties';
async function find(q) { const j = await (await api(`${DRIVE()}/drive/v3/files?q=${encodeURIComponent(q + ' and trashed=false')}&fields=files(${FIELDS})&orderBy=createdTime&pageSize=10&supportsAllDrives=true&includeItemsFromAllDrives=true`)).json(); return j.files; }

export const drive = {
  /** Folder for a path such as ["01 - فيديوهات الآبار","Raw","1620"]. Created once, then remembered. */
  async folder(parts) {
    const path = parts.join('/'), known = get('SELECT * FROM folders WHERE path=?', path);
    if (known) return { id: known.drive_id, url: known.url };
    return exclusive('folder:' + path, async () => {
      const again = get('SELECT * FROM folders WHERE path=?', path); if (again) return { id: again.drive_id, url: again.url };
      const root = config().drive;
      if (!parts.length && root.rootId) return { id: root.rootId, url: `https://drive.google.com/drive/folders/${root.rootId}` };
      const parent = parts.length ? (await drive.folder(parts.slice(0, -1))).id : 'root', name = parts.length ? parts.at(-1) : root.rootName;
      const q = `name='${esc(name)}' and '${esc(parent)}' in parents and mimeType='application/vnd.google-apps.folder'`;
      let f = (await find(q))[0];
      if (!f) f = await (await api(`${DRIVE()}/drive/v3/files?fields=${FIELDS}&supportsAllDrives=true`, { method: 'POST', idempotent: false, json: { name, parents: [parent], mimeType: 'application/vnd.google-apps.folder' } })).json();
      insert('folders', { path, drive_id: f.id, url: f.webViewLink }, true);
      return { id: f.id, url: f.webViewLink };
    });
  },
  /** Uploads a file once per folder and content hash. A file whose size does not match after upload is an error. */
  async upload({ folderId, name, path, mime, sha256, replaceKey }) {
    return exclusive(`upload:${folderId}:${replaceKey || sha256}`, async () => {
      const size = fs.statSync(path).size, tag = (k, v) => `appProperties has { key='${k}' and value='${esc(v)}' }`;
      const same = (await find(`'${esc(folderId)}' in parents and ${tag('hayahSha', sha256)}`)).find(f => Number(f.size) === size);
      if (same) return { id: same.id, url: same.webViewLink, existed: true };
      const old = replaceKey && (await find(`'${esc(folderId)}' in parents and ${tag('hayahKey', replaceKey)}`))[0];
      const meta = { name, appProperties: { hayahSha: sha256, ...(replaceKey ? { hayahKey: replaceKey } : {}) }, ...(old ? {} : { parents: [folderId] }) };
      const start = await api(`${DRIVE()}/upload/drive/v3/files${old ? '/' + old.id : ''}?uploadType=resumable&fields=${FIELDS}&supportsAllDrives=true`, { method: old ? 'PATCH' : 'POST', json: meta, headers: { 'x-upload-content-type': mime, 'x-upload-content-length': String(size) } });
      const session = start.headers.get('location'); if (!session) throw new Error('Google Drive did not open an upload session');
      const CHUNK = 16 * 1024 * 1024; let at = 0, done, failures = 0;
      while (!done) {
        const end = Math.min(at + CHUNK, size), blob = (await fs.openAsBlob(path)).slice(at, end);
        try {
          const r = await request(session, { method: 'PUT', body: blob, retries: 0, timeout: 600000, okStatus: [308], label: 'Google Drive upload', headers: { 'content-range': size ? `bytes ${at}-${end - 1}/${size}` : 'bytes */0' } });
          if (r.status === 308) { const range = r.headers.get('range'); at = range ? Number(range.split('-')[1]) + 1 : 0; } else done = await r.json();
          failures = 0;
        } catch (e) {
          if (e instanceof PermanentError || ++failures > 4) throw e;
          // Ask Google how much arrived, then continue from there.
          const r = await request(session, { method: 'PUT', okStatus: [308], label: 'Google Drive resume', headers: { 'content-range': `bytes */${size}` } });
          if (r.status === 308) { const range = r.headers.get('range'); at = range ? Number(range.split('-')[1]) + 1 : 0; } else done = await r.json();
        }
      }
      if (Number(done.size) !== size) throw new Error(`Upload of ${name} is incomplete (${done.size} of ${size} bytes)`);
      return { id: done.id, url: done.webViewLink, existed: false };
    });
  },
  /** Confirms the account can write where files will go. */
  async check() { const f = await drive.folder([]); const j = await (await api(`${DRIVE()}/drive/v3/files/${f.id}?fields=id,name,capabilities(canAddChildren)&supportsAllDrives=true`)).json(); if (!j.capabilities?.canAddChildren) throw new PermanentError('No permission to add files to the Drive folder'); return f; },
  forget: () => run('DELETE FROM folders'),
};
