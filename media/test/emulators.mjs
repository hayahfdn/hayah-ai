// Local stand-ins for Google, WhatsApp and Claude, used only by the tests. They follow the public API shapes and can be told to fail.
import http from 'node:http';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';

export const STAGE_COLORS = { arrival: [200, 60, 60], first_strike: [60, 200, 60], drilling: [60, 60, 200], water_out: [200, 200, 60], pump_bricks: [200, 60, 200], cement: [60, 200, 200], paint_plaque: [230, 140, 40], dua: [130, 70, 180], opening: [150, 220, 150], other: [128, 128, 128] };
const colIndex = s => [...s].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;

export function startEmulators(port) {
  const st = { sheets: new Map(), files: new Map(), uploads: new Map(), media: new Map(), sent: [], sentMedia: new Map(), faults: [], calls: {}, plaque: {}, inspections: [], plans: [], errors: [] };
  st.files.set('root', { id: 'root', name: 'My Drive', folder: true, parents: [], appProperties: {} });
  /** Makes the next matching calls fail: {match, status, times, headers, drop} */
  st.fail = f => st.faults.push({ times: 1, ...f });
  const link = f => f.folder ? `https://drive.google.com/drive/folders/${f.id}` : `https://drive.google.com/file/d/${f.id}/view`;
  const out = f => ({ id: f.id, name: f.name, size: f.folder ? undefined : String(f.data?.length ?? 0), webViewLink: link(f), appProperties: f.appProperties });
  const avg = b64 => new Promise((ok, no) => { const p = execFile('ffmpeg', ['-v', 'error', '-i', 'pipe:0', '-vf', 'crop=iw/2:ih/4:iw/4:ih/8,scale=1:1:flags=area', '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'], { encoding: 'buffer' }, (e, o) => e ? no(e) : ok([...o])); p.stdin.end(Buffer.from(b64, 'base64')); });
  const nearest = c => Object.entries(STAGE_COLORS).map(([k, v]) => [k, Math.hypot(...v.map((x, i) => x - c[i]))]).sort((a, b) => a[1] - b[1])[0][0];

  async function claude(body) {
    const schema = body.output_config.format.schema.properties; let data;
    if (schema.files) {
      const content = body.messages[0].content, text = content.at(-1).text, id = /Project (\w+)/.exec(text)[1], ids = [...text.matchAll(/^- (\w+):/gm)].map(m => m[1]), files = {}; let ref;
      const shots = []; for (const b of content.slice(0, -1)) b.type === 'text' ? ref = /^(\w+) \((\w+)(?:, ([\d.]+)s)?/.exec(b.text) : shots.push([ref, b.source.data]);
      for (const [r, img] of shots) { const s = nearest(await avg(img)); (files[r[1]] ??= { ref: r[1], stages: [], quality: 'good', best_start: 0, best_end: Number(r[3] ?? 0), description: `لون ${s}`, issue: '', kind: r[2] }); if (ids.includes(s) && !files[r[1]].stages.includes(s) && r[2] === 'video') files[r[1]].stages.push(s); }
      const o = st.plaque[id] ?? {}; st.inspections.push({ id, images: shots.length, model: body.model, frames: content.filter(b => b.type === 'image').length });
      data = { files: Object.values(files).map(({ kind, ...f }) => f), plaque: { readable: true, project_number: id, names: [o.name ?? `عميل ${id}`], country_ar: 'بنغلاديش', dedication: 'deceased', honorific: 'رحمه الله', best_ref: Object.keys(files)[0], best_time: 0, box: [0.2, 0.2, 0.8, 0.5], ...o.plaque }, same_project: o.same_project ?? true, same_project_reason: '', problems: [], recommendations: [], confidence: o.confidence ?? 0.95 };
    } else {
      const t = body.messages[0].content, files = JSON.parse(t.split('Inspected files:\n')[1].split('\n\n')[0]), id = /Project (\w+)/.exec(t)[1], stages = /Stages in order: (.*)/.exec(t)[1].split(', '), v = s => files.find(f => f.type === 'video' && f.stages.includes(s));
      const bad = st.plans.filter(p => p.id === id).length === 0 && st.badFirstPlan === id; st.plans.push({ id, fix: t.includes('rejected by the automatic check'), feedback: /with this note: (.*)/.exec(t)?.[1] });
      data = { hook: { ref: (v('opening') ?? files.find(f => f.type === 'video')).ref, start: 0.5 }, stages: stages.filter(s => !['dua', 'opening'].includes(s)).map(s => ({ stage: s, ref: bad ? 'V99' : v(s).ref, start: 0.5, end: 2 })), dua: { ref: v('dua')?.ref ?? '' }, opening: v('opening') ? [{ ref: v('opening').ref, start: 0.5, end: 2 }] : [], photos: files.filter(f => f.type === 'photo').slice(0, 2).map(f => f.ref), instructions: 'اختبار' };
    }
    return { id: 'msg_test', type: 'message', role: 'assistant', model: body.model, stop_reason: 'end_turn', stop_sequence: null, content: [{ type: 'text', text: JSON.stringify(data) }], usage: { input_tokens: 1000, output_tokens: 200 } };
  }
  function range(sheet, r) {
    const m = /^'((?:[^']|'')*)'(?:!(.*))?$/.exec(r), tab = m[1].replace(/''/g, "'"), rows = sheet.tabs.get(tab); if (!rows) throw Object.assign(new Error(`Unable to parse range: ${r}`), { status: 400 });
    const c = m[2] || 'A:AZ', a = /^([A-Z]*)(\d*)(?::([A-Z]*)(\d*))?$/.exec(c); return { rows, r0: a[2] ? a[2] - 1 : 0, r1: a[4] ? a[4] - 1 : a[2] && !a[3] ? a[2] - 1 : Infinity, c0: a[1] ? colIndex(a[1]) : 0, c1: a[3] ? colIndex(a[3]) : a[1] && c.includes(':') ? colIndex(a[1]) : Infinity };
  }
  const srv = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x'), p = decodeURIComponent(url.pathname), q = url.searchParams, chunks = []; for await (const c of req) chunks.push(c); const raw = Buffer.concat(chunks);
    const send = (s, o, h = {}) => { res.writeHead(s, { 'content-type': 'application/json', ...h }); res.end(o === undefined ? '' : JSON.stringify(o)); }, body = () => JSON.parse(raw), key = `${req.method} ${p}`;
    st.calls[key.replace(/\/[\w-]{12,}/g, '/*')] = (st.calls[key.replace(/\/[\w-]{12,}/g, '/*')] ?? 0) + 1;
    const f = st.faults.find(x => x.times > 0 && x.match.test(key) && (!x.when || x.when({ raw, headers: req.headers, st, p })));
    try {
      if (f) { f.times--; f.hits = (f.hits ?? 0) + 1; if (f.drop) return req.socket.destroy(); return send(f.status, { error: { code: f.status, message: 'simulated failure' } }, f.headers); }
      if (p === '/token') return send(200, { access_token: 'test-access', expires_in: 3600 });
      if (/^\/(v4|drive|upload)\//.test(p) && !q.has('session') && req.headers.authorization !== 'Bearer test-access') return send(401, { error: 'unauthorized' });
      let m;
      // Sheets
      if (key === 'POST /v4/spreadsheets') { const id = 'sys_' + st.sheets.size, b = body(); st.sheets.set(id, { tabs: new Map(b.sheets.map(s => [s.properties.title, []])) }); return send(200, { spreadsheetId: id, spreadsheetUrl: `https://docs.google.com/spreadsheets/d/${id}` }); }
      if ((m = /^\/v4\/spreadsheets\/([^/:]+)(:batchUpdate|\/values\/(.+))?$/.exec(p))) {
        const s = st.sheets.get(m[1]); if (!s) return send(404, { error: 'not found' });
        if (!m[2]) return send(200, { sheets: [...s.tabs.keys()].map(title => ({ properties: { title } })) });
        if (m[2] === ':batchUpdate') { for (const r of body().requests) s.tabs.set(r.addSheet.properties.title, []); return send(200, {}); }
        const g = range(s, m[3]);
        if (req.method === 'GET') { const v = g.rows.slice(g.r0, g.r1 + 1).map(r => (r ?? []).slice(g.c0, g.c1 + 1)); while (v.length && v.at(-1).every(x => x === '' || x == null)) v.pop(); return send(200, v.length ? { values: v } : {}); }
        body().values.forEach((r, i) => { const row = g.rows[g.r0 + i] ??= []; r.forEach((x, j) => { row[g.c0 + j] = x; }); for (let j = 0; j < row.length; j++) row[j] ??= ''; }); for (let i = 0; i < g.rows.length; i++) g.rows[i] ??= []; st.writes = (st.writes ?? 0) + 1; return send(200, {});
      }
      // Drive
      if (key === 'GET /drive/v3/files') {
        const t = q.get('q'), name = /(?:^|and )name='((?:[^'\\]|\\.)*)'/.exec(t)?.[1].replace(/\\(.)/g, '$1'), parent = /'([^']+)' in parents/.exec(t)?.[1], props = [...t.matchAll(/key='(\w+)' and value='([^']*)'/g)];
        return send(200, { files: [...st.files.values()].filter(x => (!name || x.name === name) && x.parents.includes(parent) && (!t.includes('mimeType=') || x.folder) && props.every(([, k, v]) => x.appProperties?.[k] === v)).map(out) });
      }
      if (key === 'POST /drive/v3/files') { const b = body(), id = 'fld_' + crypto.randomBytes(8).toString('hex'); st.files.set(id, { id, name: b.name, folder: true, parents: b.parents, appProperties: {} }); return send(200, out(st.files.get(id))); }
      if ((m = /^\/drive\/v3\/files\/([\w-]+)$/.exec(p))) { const x = st.files.get(m[1]); return x ? send(200, { ...out(x), capabilities: { canAddChildren: !st.readOnlyDrive } }) : send(404, {}); }
      if ((m = /^\/upload\/drive\/v3\/files(?:\/([\w-]+))?$/.exec(p)) && !q.has('session')) { const id = 'up_' + crypto.randomBytes(6).toString('hex'); st.uploads.set(id, { target: m[1], meta: body(), got: Buffer.alloc(0) }); return send(200, {}, { location: `http://127.0.0.1:${port}/upload/drive/v3/files?session=${id}` }); }
      if (p === '/upload/drive/v3/files') {
        const u = st.uploads.get(q.get('session')), [, a, , total] = /^bytes (?:(\d+)-(\d+)|\*)\/(\d+)$/.exec(req.headers['content-range']);
        if (a !== undefined) { if (Number(a) !== u.got.length) return send(400, { error: `bad offset ${a}, have ${u.got.length}` }); u.got = Buffer.concat([u.got, st.cutUpload && raw.length > 1000 ? raw.subarray(0, raw.length >> 1) : raw]); if (st.cutUpload && raw.length > 1000) { st.cutUpload--; return req.socket.destroy(); } }
        if (u.got.length < Number(total)) return send(308, undefined, u.got.length ? { range: `bytes=0-${u.got.length - 1}` } : {});
        const id = u.target ?? 'file_' + crypto.randomBytes(8).toString('hex'), old = st.files.get(id); st.files.set(id, { id, parents: old?.parents ?? u.meta.parents, name: u.meta.name, appProperties: { ...old?.appProperties, ...u.meta.appProperties }, data: u.got }); return send(200, out(st.files.get(id)));
      }
      // WhatsApp
      if ((m = /^\/wa-media\/(.+)$/.exec(p))) { res.writeHead(200); return res.end(fs.readFileSync(st.media.get(m[1]))); }
      if (/^\/v\d+\.\d+\//.test(p)) {
        if (req.headers.authorization !== 'Bearer test-wa-token') return send(401, { error: 'bad token' }); const [, , a, b] = p.split('/');
        if (b === 'messages') { const x = body(), id = `wamid.out${st.sent.length}`; st.sent.push({ id, ...x }); return send(200, { messages: [{ id }] }); }
        if (b === 'media') { const id = 'wm_' + st.sentMedia.size; st.sentMedia.set(id, raw.length); return send(200, { id }); }
        if (st.media.has(a)) { const d = fs.readFileSync(st.media.get(a)); return send(200, { url: `http://127.0.0.1:${port}/wa-media/${a}`, file_size: d.length, sha256: crypto.createHash('sha256').update(d).digest('hex') }); }
        if (a === '1000000001') return send(200, { display_phone_number: '+1 555 0100', verified_name: 'TEST' }); return send(404, { error: 'media expired' });
      }
      // Claude
      if (p === '/v1/messages') { if (req.headers['x-api-key'] !== 'test-claude' && req.headers.authorization !== 'Bearer test-claude') return send(401, { type: 'error', error: { type: 'authentication_error', message: 'bad key' } }); return send(200, await claude(body())); }
      if ((m = /^\/v1\/models\/(.+)$/.exec(p))) return send(200, { id: m[1], type: 'model', display_name: m[1], created_at: '2026-01-01T00:00:00Z' });
      if (p === '/n8n-wake') { st.wakes = (st.wakes ?? 0) + 1; return send(200, {}); }
      send(404, { error: 'emulator: no route ' + key }); st.errors.push(key);
    } catch (e) { st.errors.push(`${key}: ${e.message}`); send(e.status ?? 500, { error: e.message }); }
  });
  /** Readable list of Drive paths under the root. */
  st.tree = () => { const path = f => f.parents[0] === 'root' || !f.parents[0] ? f.name : `${path(st.files.get(f.parents[0]))}/${f.name}`; return [...st.files.values()].filter(f => f.id !== 'root').map(f => path(f) + (f.folder ? '/' : '')).sort(); };
  return new Promise(ok => srv.listen(port, '127.0.0.1', () => ok({ st, stop: () => { srv.closeAllConnections(); srv.close(); } })));
}
