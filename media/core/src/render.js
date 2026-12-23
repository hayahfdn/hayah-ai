// Turns an approved timeline into the final MP4. Every segment is rendered to the same format, then joined with cross-fades.
import fs from 'node:fs';
import path from 'node:path';
import { exec, probe } from './media.js';

const FONTS = path.join(import.meta.dirname, '../assets/fonts');
const assColor = hex => { const [r, g, b] = [1, 3, 5].map(i => hex.slice(i, i + 2)); return `&H00${b}${g}${r}`.toUpperCase(); };
const assTime = t => { const c = Math.max(0, Math.round(t * 100)); return `${Math.floor(c / 360000)}:${String(Math.floor(c / 6000) % 60).padStart(2, '0')}:${String(Math.floor(c / 100) % 60).padStart(2, '0')}.${String(c % 100).padStart(2, '0')}`; };
const clean = s => String(s ?? '').replace(/[{}\\\r\n]/g, ' ').trim();
const esc = p => p.replace(/\\/g, '/').replace(/([:'\[\],;])/g, '\\$1');

/** Subtitle file with centred Arabic text. libass shapes and orders the letters correctly. */
function ass(t, lines, end) {
  const W = t.width, H = t.height;
  const ev = lines.filter(l => clean(l.text)).map(l => {
    const max = W * 0.86, text = clean(l.text); let size = l.size * W;
    const fit = l.wrap ? 1 : max / (text.length * size * 0.5); if (fit < 1) size *= fit;
    // Full shaping (HarfBuzz) is required, simple shaping leaves empty boxes. Letter by letter would break Arabic joining, so lines fade in as a whole.
    return `Dialogue: 0,${assTime(l.at)},${assTime(end)},${l.font === 'Kufam' ? 'K' : 'T'},,0,0,0,,{\\an5\\pos(${W / 2},${Math.round(l.y * H)})\\fs${Math.round(size)}\\c${assColor(l.color)}&\\fad(350,0)${l.wrap ? '\\q0' : '\\q2'}}${text}`;
  });
  const m = Math.round(W * 0.07);
  return `[Script Info]\nScriptType: v4.00+\nPlayResX: ${W}\nPlayResY: ${H}\nScaledBorderAndShadow: yes\n\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\nStyle: K,Kufam ExtraBold,60,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,5,${m},${m},0,-1\nStyle: T,Tajawal,60,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,-1,0,0,0,100,100,0,0,1,0,0,5,${m},${m},0,-1\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n${ev.join('\n')}\n`;
}

/** Checks a timeline against the real files. Returns the cleaned timeline or a list of errors. */
export function checkTimeline(p, files, stages, t) {
  const by = new Map(files.map(f => [f.ref, f])), errors = [], out = { hook: null, stages: [], dua: null, opening: [], photos: [], instructions: clean(p.instructions) };
  const span = (c, what, min = 1) => {
    const f = by.get(c.ref); if (!f || f.type !== 'video') { errors.push(`${what}: ${c.ref} is not a video in this project`); return null; }
    const start = Math.max(0, Number(c.start)), end = Math.min(f.duration, Number(c.end));
    if (!(end - start >= min)) { errors.push(`${what}: ${c.ref} from ${c.start} to ${c.end} does not fit a ${f.duration.toFixed(1)}s video`); return null; }
    return { ref: c.ref, start, end: Math.min(end, start + t.clipSeconds * 2) };
  };
  const wanted = stages.filter(s => !['dua', 'opening'].includes(s.id));
  for (const s of wanted) {
    const c = p.stages.find(x => x.stage === s.id);
    if (!c) { if (s.required) errors.push(`stage ${s.id} is missing`); continue; }
    const f = by.get(c.ref); if (f && !f.stages.includes(s.id)) { errors.push(`${c.ref} was not inspected as ${s.id}`); continue; }
    if (f?.type === 'photo') { out.stages.push({ stage: s.id, ref: c.ref, photo: true }); continue; }
    const v = span(c, `stage ${s.id}`); if (v) out.stages.push({ stage: s.id, ...v });
  }
  const dua = stages.find(s => s.id === 'dua');
  if (p.dua?.ref) { const f = by.get(p.dua.ref); if (!f || f.type !== 'video' || !f.stages.includes('dua')) errors.push('dua: not a video inspected as dua'); else out.dua = { ref: f.ref, start: 0, end: f.duration }; }
  else if (dua?.required) errors.push('dua is missing');
  for (const c of p.opening.slice(0, t.maxOpeningClips)) { const v = span(c, 'opening'); if (v && v.ref !== out.dua?.ref) out.opening.push(v); }
  for (const r of p.photos.slice(0, t.maxPhotos)) if (by.get(r)?.type === 'photo') out.photos.push(r); else errors.push(`photo ${r} is not a photo in this project`);
  const h = span({ ref: p.hook.ref, start: p.hook.start, end: Number(p.hook.start) + t.hookSeconds }, 'hook', Math.min(1, t.hookSeconds)); if (h) out.hook = h;
  if (!out.stages.length && !out.opening.length && !out.dua) errors.push('the timeline is empty');
  return { errors, timeline: out };
}

export async function render({ timeline, files, template: t, project, plaque, assets, dir, output, log = () => {} }) {
  fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true });
  const W = t.width, H = t.height, by = new Map(files.map(f => [f.ref, f])), k = W / 1080, segs = [];
  const venc = ['-c:v', 'libx264', '-preset', t.preset, '-crf', '16', '-pix_fmt', 'yuv420p', '-r', String(t.fps), '-an'];
  const logo = assets.logo ? ['-i', assets.logo] : [], even = n => Math.round(n / 2) * 2;
  const mark = `scale=${even(t.logoWidth * k)}:-1`, margin = Math.round(t.logoMargin * k), full = `scale=${W}:${H}:force_original_aspect_ratio`;

  /** Tall footage fills the frame. Wide footage sits over a blurred copy, never over black bars. */
  const fill = f => f.height >= f.width ? `${full}=increase,crop=${W}:${H}`
    : `split[a][b];[a]scale=${even(W / 4)}:${even(H / 4)}:force_original_aspect_ratio=increase,crop=${even(W / 4)}:${even(H / 4)},gblur=sigma=10,eq=brightness=-0.15,scale=${W}:${H}[bg];[b]${full}=decrease[fg];[bg][fg]overlay=(W-w)/2:(H-h)/2`;
  const shot = async (kind, ref, start, dur, photo) => {
    const f = by.get(ref), out = path.join(dir, `seg_${segs.length}.mp4`), frames = Math.round(dur * t.fps);
    const move = photo ? `,scale=${even(W * 1.5)}:-2,zoompan=z='1+0.06*on/${frames}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${frames}:s=${W}x${H}:fps=${t.fps}` : `,fps=${t.fps}`;
    const chain = `[0:v]${fill(f)}${move},setsar=1${logo.length ? `[v];[1:v]${mark}[l];[v][l]overlay=${margin}:${margin}` : ''},tpad=stop_mode=clone:stop_duration=2,format=yuv420p[o]`;
    await exec('ffmpeg', ['-nostdin', '-v', 'error', '-y', ...(photo ? [] : ['-ss', start.toFixed(3)]), '-protocol_whitelist', 'file', '-i', f.path, ...logo, '-filter_complex', chain, '-map', '[o]', '-frames:v', String(frames), ...venc, out]);
    segs.push({ kind, path: out, dur: frames / t.fps, ref, start }); log(kind, ref);
  };
  const card = async (kind, dur, lines, picture) => {
    const out = path.join(dir, `seg_${segs.length}.mp4`), sub = path.join(dir, `${kind}.ass`); fs.writeFileSync(sub, ass(t, lines, dur + 1));
    const back = path.join(dir, 'background.ppm');
    if (!fs.existsSync(back)) {
      const [a, b] = t.background.map(c => [1, 3, 5].map(i => parseInt(c.slice(i, i + 2), 16))), px = Buffer.alloc(W * H * 3);
      for (let y = 0; y < H; y++) px.fill(Buffer.from(a.map((v, i) => Math.round(v + (b[i] - v) * y / (H - 1)))), y * W * 3, (y + 1) * W * 3);
      fs.writeFileSync(back, Buffer.concat([Buffer.from(`P6 ${W} ${H} 255\n`), px]));
    }
    const inputs = ['-loop', '1', '-framerate', String(t.fps), '-i', back];
    let chain = '[0:v]format=yuv420p[b0]', n = 1, last = 'b0';
    // The logo is fitted into a box above the slogan, whatever its shape.
    if (assets.logo) { inputs.push('-i', assets.logo); chain += `;[${n}:v]scale=${even((kind === 'intro' ? 250 : 420) * k)}:${even(H * (kind === 'intro' ? 0.14 : 0.23))}:force_original_aspect_ratio=decrease[l];[${last}][l]overlay=(W-w)/2:${Math.round(H * (kind === 'intro' ? 0.026 : 0.09))}[b${n}]`; last = `b${n++}`; }
    if (picture) { inputs.push('-i', picture); chain += `;[${n}:v]scale=${even(W * 0.82)}:${even(H * 0.36)}:force_original_aspect_ratio=decrease,pad=iw+${even(16 * k)}:ih+${even(16 * k)}:${even(8 * k)}:${even(8 * k)}:white[p];[${last}][p]overlay=x=(W-w)/2:y='${Math.round(H * 0.43)}-h/2+${Math.round(H * 0.06)}*pow(max(0\\,1-t/0.8)\\,3)'[b${n}]`; last = `b${n++}`; }
    chain += `;[${last}]ass=filename=${esc(sub)}:fontsdir=${esc(FONTS)}:shaping=complex,format=yuv420p[o]`;
    await exec('ffmpeg', ['-nostdin', '-v', 'error', '-y', ...inputs, '-filter_complex', chain, '-map', '[o]', '-frames:v', String(Math.round(dur * t.fps)), ...venc, out]);
    segs.push({ kind, path: out, dur: Math.round(dur * t.fps) / t.fps }); log(kind);
  };

  if (timeline.hook) await shot('hook', timeline.hook.ref, timeline.hook.start, Math.min(t.hookSeconds, timeline.hook.end - timeline.hook.start));
  const names = plaque?.names?.length ? plaque.names : [project.customer], gift = plaque?.dedication === 'gift', y0 = 0.66;
  await card('intro', t.introSeconds, [
    { text: t.slogan, at: 0.2, y: 0.2, size: 0.054, color: t.blue, font: 'Kufam' },
    { text: project.country ? t.introLead.replace('{country}', project.country) : '', at: 0.9, y: y0, size: 0.048, color: t.gold },
    { text: gift ? t.introGift : t.introDeceased, at: 1.6, y: y0 + 0.05, size: 0.044, color: t.gold },
    ...names.slice(0, 3).map((n, i) => ({ text: n, at: 2.1 + i * 0.5, y: y0 + 0.1 + i * 0.05, size: 0.074, color: t.blue, font: 'Kufam' })),
    { text: gift ? '' : plaque?.honorific, at: 3.4, y: y0 + 0.1 + Math.min(names.length, 3) * 0.05, size: 0.044, color: t.gold },
    { text: t.introProject.replace('{id}', project.project_id), at: 4, y: 0.93, size: 0.038, color: t.gold }], plaque?.image);
  for (const s of timeline.stages) await shot('stage', s.ref, s.start ?? 0, s.photo ? t.photoSeconds : s.end - s.start, s.photo);
  if (timeline.dua) await shot('dua', timeline.dua.ref, 0, timeline.dua.end);
  for (const s of timeline.opening) await shot('opening', s.ref, s.start, s.end - s.start);
  for (const r of timeline.photos) await shot('photo', r, 0, t.photoSeconds, true);
  if (assets.outro) {
    const p = await probe(assets.outro), out = path.join(dir, `seg_${segs.length}.mp4`), n = Math.floor(p.duration * t.fps);
    await exec('ffmpeg', ['-nostdin', '-v', 'error', '-y', '-i', assets.outro, '-vf', `${full}=increase,crop=${W}:${H},fps=${t.fps},setsar=1,format=yuv420p`, '-frames:v', String(n), ...venc, out]);
    segs.push({ kind: 'outro', path: out, dur: n / t.fps, sound: p.audio ? assets.outro : null });
  } else await card('outro', t.outroSeconds, [
    { text: t.slogan, at: 0.5, y: 0.36, size: 0.07, color: t.blue, font: 'Kufam' }, { text: t.outroPhone, at: 1.4, y: 0.46, size: 0.06, color: t.blue }, { text: t.outroSite, at: 2.1, y: 0.515, size: 0.055, color: t.blue },
    { text: 'ننفّذ مشاريعنا في', at: 3, y: 0.61, size: 0.044, color: t.gold }, { text: t.outroCountries, at: 3.4, y: 0.7, size: 0.043, color: t.blue, wrap: true }, { text: t.outroButton, at: 4.6, y: 0.85, size: 0.062, color: t.gold, font: 'Kufam' }]);

  // Join pictures. Each cross-fade overlaps two segments, so later segments start earlier by that much.
  const X = t.transition; let at = 0; for (const [i, s] of segs.entries()) { s.at = at; at += s.dur - (i < segs.length - 1 ? X : 0); }
  const total = at, inputs = segs.flatMap(s => ['-i', s.path]); let chain = segs.map((_, i) => `[${i}:v]settb=AVTB,fps=${t.fps},format=yuv420p[s${i}]`).join(';'), last = 's0';
  for (let i = 1; i < segs.length; i++) { chain += `;[${last}][s${i}]xfade=transition=fade:duration=${X}:offset=${segs[i].at.toFixed(3)}[x${i}]`; last = `x${i}`; }

  // Sound: silent hook, first track until the dua, only the clip's own sound in the dua, second track until the outro.
  const A = [], ai = ['-f', 'lavfi', '-t', total.toFixed(3), '-i', 'anullsrc=r=48000:cl=stereo']; let a = 1; const fmt = 'aresample=48000,aformat=channel_layouts=stereo';
  const dua = segs.find(s => s.kind === 'dua'), outro = segs.at(-1), intro = segs.find(s => s.kind === 'intro'), firstEnd = dua ? dua.at : outro.at;
  const music = (file, from, to) => { const d = to - from; if (!file || d < 1) return; ai.push('-i', file); A.push(`[${a++}:a:0]${fmt},atrim=0:${d.toFixed(3)},asetpts=PTS-STARTPTS,afade=t=out:st=${Math.max(0, d - 1.5).toFixed(3)}:d=1.5,adelay=${Math.round(from * 1000)}:all=1`); };
  music(assets.music1, intro.at, firstEnd); if (dua) music(assets.music2, dua.at + dua.dur, outro.at);
  if (dua && by.get(dua.ref).audio) { ai.push('-i', by.get(dua.ref).path); A.push(`[${a++}:a:0]${fmt},atrim=0:${dua.dur.toFixed(3)},asetpts=PTS-STARTPTS,afade=t=in:d=0.3,afade=t=out:st=${(dua.dur - 0.4).toFixed(3)}:d=0.4,adelay=${Math.round(dua.at * 1000)}:all=1`); }
  if (outro.sound) { ai.push('-i', outro.sound); A.push(`[${a++}:a:0]${fmt},adelay=${Math.round(outro.at * 1000)}:all=1`); }
  const wav = path.join(dir, 'sound.wav'), silent = path.join(dir, 'picture.mp4');
  const mix = A.map((x, i) => `${x}[a${i}]`).concat(`[0:a]${A.map((_, i) => `[a${i}]`).join('')}amix=inputs=${A.length + 1}:normalize=0:duration=first${A.length ? ',loudnorm=I=-16:TP=-1.5' : ''},aresample=48000[m]`).join(';');
  await Promise.all([
    exec('ffmpeg', ['-nostdin', '-v', 'error', '-y', ...inputs, '-filter_complex', chain, '-map', `[${last}]`, '-c:v', 'libx264', '-preset', t.preset, '-crf', String(t.crf), '-pix_fmt', 'yuv420p', '-r', String(t.fps), silent], { timeout: 40 * 60000 }),
    exec('ffmpeg', ['-nostdin', '-v', 'error', '-y', ...ai, '-filter_complex', mix, '-map', '[m]', '-t', total.toFixed(3), wav])]);
  const tmp = output + '.part.mp4';
  await exec('ffmpeg', ['-nostdin', '-v', 'error', '-y', '-i', silent, '-i', wav, '-map', '0:v', '-map', '1:a', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-shortest', '-movflags', '+faststart', tmp]);
  fs.renameSync(tmp, output); fs.rmSync(dir, { recursive: true, force: true });
  return { duration: total, segments: segs.map(({ kind, ref, at, dur }) => ({ kind, ref, at: +at.toFixed(2), dur: +dur.toFixed(2) })) };
}

/** Final quality control on the finished file. */
export async function qualityCheck(file, t, expected, dua) {
  const checks = [], add = (name, ok, detail = '') => checks.push({ name, ok: Boolean(ok), detail: String(detail) });
  const exists = fs.existsSync(file) && fs.statSync(file).size > 10000; add('الملف موجود', exists); if (!exists) return { ok: false, checks };
  const p = await probe(file); add('الفيديو يفتح', p.ok, p.error ?? ''); if (!p.ok) return { ok: false, checks };
  add('الأبعاد صحيحة', p.width === t.width && p.height === t.height, `${p.width}x${p.height}`); add('المدة صحيحة', Math.abs(p.duration - expected) < 1.5, `${p.duration.toFixed(1)}s / ${expected.toFixed(1)}s`); add('يوجد مسار صوت', p.audio);
  try {
    const { err } = await exec('ffmpeg', ['-nostdin', '-hide_banner', '-v', 'info', '-xerror', '-i', file, '-map', '0', '-vf', `scale=270:-2,blackdetect=d=1.5:pix_th=0.05`, '-f', 'null', '-']);
    add('الملف سليم حتى نهايته', !/Invalid NAL|error while decoding|corrupt/i.test(err)); add('لا توجد مقاطع سوداء', !/black_start/.test(err));
  } catch (e) { add('الملف سليم حتى نهايته', false, e.message.slice(-200)); }
  if (dua) { const { err } = await exec('ffmpeg', ['-nostdin', '-hide_banner', '-ss', String(dua.at + 1), '-t', String(Math.max(1, dua.dur - 2)), '-i', file, '-vn', '-af', 'volumedetect', '-f', 'null', '-']); const v = Number(err.match(/mean_volume:\s*(-?[\d.]+)/)?.[1]); add('صوت الدعاء مسموع', v > -45, `${v} dB`); }
  return { ok: checks.every(c => c.ok), checks };
}
/** Smaller copy that fits WhatsApp's 16 MB video limit. */
export async function whatsappCopy(file, out, duration) {
  const kbps = Math.floor(14.5 * 8 * 1000 / duration) - 96; if (kbps < 250) return null;
  await exec('ffmpeg', ['-nostdin', '-v', 'error', '-y', '-i', file, '-vf', "scale='min(720,iw)':-2", '-c:v', 'libx264', '-preset', 'veryfast', '-b:v', `${Math.min(kbps, 2500)}k`, '-maxrate', `${Math.min(kbps, 2500)}k`, '-bufsize', `${Math.min(kbps, 2500) * 2}k`, '-profile:v', 'main', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '96k', '-movflags', '+faststart', out]);
  return fs.statSync(out).size <= 16 * 1000 * 1000 ? out : null;
}
