import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { STAGE_COLORS } from './emulators.mjs';
export const sleep = ms => new Promise(r => setTimeout(r, ms));
const ff = a => execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-y', ...a]);

/** One small clip per stage. Each project gets its own copy with different bytes, so files are never shared by accident. */
export function makeMedia(dir) {
  fs.mkdirSync(dir, { recursive: true }); const hex = c => '0x' + c.map(x => x.toString(16).padStart(2, '0')).join('');
  for (const [s, c] of Object.entries(STAGE_COLORS)) { const f = path.join(dir, s + '.mp4'); if (!fs.existsSync(f)) ff(['-f', 'lavfi', '-i', `color=${hex(c)}:s=360x640:r=15:d=3`, '-f', 'lavfi', '-i', 'sine=440:d=3', '-vf', "drawgrid=w=40:h=40:t=2:c=black@0.15,drawbox=x=0:y=500:w=360:h=140:c=black@0.3:t=fill", '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '15', '-c:a', 'aac', f]); }
  if (!fs.existsSync(path.join(dir, 'photo.jpg'))) ff(['-f', 'lavfi', '-i', 'color=0x96dc96:s=720x960', '-vf', 'drawgrid=w=60:h=60:t=2:c=black@0.2', '-frames:v', '1', path.join(dir, 'photo.jpg')]);
  return (stage, tag) => { const ext = stage === 'photo' ? 'jpg' : 'mp4', out = path.join(dir, `${tag}_${stage}.${ext}`); if (!fs.existsSync(out)) ext === 'jpg' ? fs.writeFileSync(out, Buffer.concat([fs.readFileSync(path.join(dir, 'photo.jpg')), Buffer.from(tag)])) : ff(['-i', path.join(dir, stage + '.mp4'), '-c', 'copy', '-metadata', `comment=${tag}`, out]); return out; };
}
export const pdf = (file, tag) => { fs.writeFileSync(file, `%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]>>endobj\n% ${tag}\ntrailer<</Root 1 0 R>>\n%%EOF`); return file; };

let n = 0, clock = Date.now() - 3600e3;
/** Builds WhatsApp webhooks exactly like Meta sends them, one message per webhook, signed with the app secret. */
export function phoneOf(st, from, name, secret) {
  const wrap = m => ({ object: 'whatsapp_business_account', entry: [{ id: 'WABA', changes: [{ field: 'messages', value: { messaging_product: 'whatsapp', metadata: { display_phone_number: '15550100', phone_number_id: '1000000001' }, contacts: [{ profile: { name }, wa_id: from }], messages: [{ from, id: `wamid.in${++n}`, timestamp: String(Math.floor((clock += 1000) / 1000)), ...m }] } }] }] });
  const media = (file, type, extra = {}) => { const id = `media${n + 1}x${crypto.randomBytes(3).toString('hex')}`; st.media.set(id, file); return wrap({ type, [type]: { id, mime_type: type === 'image' ? 'image/jpeg' : type === 'video' ? 'video/mp4' : 'application/pdf', ...extra } }); };
  return { text: (body, extra = {}) => wrap({ type: 'text', text: { body }, ...extra }), video: (f, caption) => media(f, 'video', caption ? { caption } : {}), photo: f => media(f, 'image'), doc: (f, filename, caption) => media(f, 'document', { filename, ...(caption ? { caption } : {}) }), location: (latitude, longitude) => wrap({ type: 'location', location: { latitude, longitude } }), button: (id, title) => wrap({ type: 'interactive', interactive: { type: 'button_reply', button_reply: { id, title } } }) };
}
export const sign = (raw, secret) => 'sha256=' + crypto.createHmac('sha256', secret).update(raw).digest('hex');
export function run(cmd, args, env, log, cwd) { const o = fs.openSync(log, 'a'), p = spawn(cmd, args, { env, cwd, stdio: ['ignore', o, o] }); p.done = new Promise(r => p.on('exit', r)); return p; }
