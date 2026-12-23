import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export function exec(cmd, args, { timeout = 600000, input } = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: [input ? 'pipe' : 'ignore', 'pipe', 'pipe'] }), out = []; let err = '';
    const t = setTimeout(() => p.kill('SIGKILL'), timeout);
    p.stdout.on('data', d => out.push(d)); p.stderr.on('data', d => { err = (err + d).slice(-20000); });
    p.on('error', e => { clearTimeout(t); reject(e); });
    p.on('close', code => { clearTimeout(t); code === 0 ? resolve({ out: Buffer.concat(out), err }) : reject(new Error(`${cmd} failed (${code ?? 'timeout'}): ${err.slice(-600)}`)); });
    if (input) p.stdin.end(input);
  });
}
export const sha256 = async file => { const h = crypto.createHash('sha256'); for await (const c of fs.createReadStream(file)) h.update(c); return h.digest('hex'); };

/** What the file really is, by content rather than by name. */
export async function probe(file) {
  try {
    const j = JSON.parse((await exec('ffprobe', ['-v', 'error', '-protocol_whitelist', 'file', '-show_entries', 'format=duration,format_name:stream=codec_type,codec_name,width,height,avg_frame_rate:stream_side_data=rotation', '-of', 'json', file], { timeout: 60000 })).out);
    const v = j.streams?.find(s => s.codec_type === 'video'), a = j.streams?.some(s => s.codec_type === 'audio') ?? false;
    if (!v?.width) return { ok: false, error: 'لا توجد صورة في الملف' };
    const rot = Math.abs(v.side_data_list?.find(s => s.rotation != null)?.rotation ?? 0) % 180 === 90, duration = Number(j.format.duration) || 0;
    const still = /image2|_pipe|webp|heif/.test(j.format.format_name) || ['mjpeg', 'png', 'webp'].includes(v.codec_name) && duration < 0.2;
    return { ok: true, type: still ? 'photo' : 'video', width: rot ? v.height : v.width, height: rot ? v.width : v.height, duration, audio: a, codec: v.codec_name };
  } catch (e) { return { ok: false, error: e.message.slice(0, 300) }; }
}

/** Decodes the whole file. Detects damage, blur, black picture and silence. */
export async function technicalCheck(file, p) {
  if (!p.ok) return { ok: false, problems: ['الملف تالف أو غير قابل للفتح'] };
  const problems = [];
  const vf = p.type === 'video' ? 'fps=2,scale=480:-2,blackdetect=d=1:pix_th=0.08,blurdetect=block_width=32:block_height=32' : 'scale=480:-2,blurdetect=block_width=32:block_height=32';
  let err;
  try { ({ err } = await exec('ffmpeg', ['-nostdin', '-hide_banner', '-v', 'info', '-protocol_whitelist', 'file', '-i', file, '-map', '0:v:0', ...(p.audio ? ['-map', '0:a:0', '-af', 'volumedetect'] : []), '-vf', vf, '-f', 'null', '-'])); }
  catch (e) { return { ok: false, problems: ['تعذر تشغيل الملف كاملاً، يبدو أنه تالف'], detail: e.message.slice(-300) }; }
  const damage = err.match(/(Invalid NAL|error while decoding|Error submitting packet|corrupt|Invalid data found|partial file|moov atom|decode_slice|overread|co located POCs)/gi)?.length ?? 0;
  const end = [...err.matchAll(/time=(\d+):(\d+):([\d.]+)/g)].at(-1), played = end ? end[1] * 3600 + end[2] * 60 + Number(end[3]) : 0;
  if (p.type === 'video') {
    if (damage > 3 || (played && played < p.duration * 0.9 - 1)) return { ok: false, problems: ['الفيديو تالف أو غير مكتمل'], damage, played };
    if (p.duration < 1) problems.push('الفيديو أقصر من ثانية');
    const black = [...err.matchAll(/black_duration:([\d.]+)/g)].reduce((s, m) => s + Number(m[1]), 0); if (black > p.duration * 0.5) problems.push('معظم الفيديو أسود');
  }
  const blur = Number(err.match(/blur mean:\s*([\d.]+)/)?.[1]) || null, volume = Number(err.match(/mean_volume:\s*(-?[\d.]+)/)?.[1]);
  if (Math.min(p.width, p.height) < 360) problems.push('دقة منخفضة');
  if (blur > 14) problems.push('الصورة غير واضحة');
  return { ok: true, problems, blur, volume: Number.isFinite(volume) ? volume : null };
}
/** Evenly spaced frames, small enough for vision analysis. Returns [{t, path}]. */
export async function frames(file, p, count, size, dir, name) {
  fs.mkdirSync(dir, { recursive: true });
  const scale = `scale='if(gt(iw,ih),min(${size},iw),-2)':'if(gt(iw,ih),-2,min(${size},ih))'`, out = [];
  const times = p.type === 'photo' ? [null] : Array.from({ length: count }, (_, i) => Math.max(0, p.duration * (i + 0.5) / count));
  for (const [i, t] of times.entries()) {
    const f = path.join(dir, `${name}_${i}.jpg`);
    await exec('ffmpeg', ['-nostdin', '-v', 'error', '-y', '-protocol_whitelist', 'file', ...(t == null ? [] : ['-ss', t.toFixed(2)]), '-i', file, '-map_metadata', '-1', '-frames:v', '1', '-vf', scale, '-q:v', '4', f], { timeout: 60000 });
    if (fs.existsSync(f)) out.push({ t, path: f });
  }
  return out;
}
