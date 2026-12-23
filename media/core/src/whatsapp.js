// WhatsApp adapter layer. The rest of the system only knows: verify(), parse(), download(), sendText(), sendMedia(), sendTemplate(), sendChoice().
// To change provider, add another object with the same functions to PROVIDERS and pick it in settings.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { config, secret } from './config.js';
import { request, PermanentError } from './util.js';

const base = () => `${process.env.WHATSAPP_BASE || 'https://graph.facebook.com'}/${config().whatsapp.apiVersion}`;
const auth = () => { const t = secret('WHATSAPP_TOKEN'); if (!t) throw new PermanentError('WhatsApp is not connected'); return { authorization: `Bearer ${t}` }; };
const send = async body => {
  const id = config().whatsapp.phoneNumberId; if (!id) throw new PermanentError('WhatsApp phone number is not configured');
  // Not repeated on unclear failures here: the outbox decides, so nobody receives the same notice twice by accident.
  const r = await request(`${base()}/${id}/messages`, { method: 'POST', idempotent: false, label: 'WhatsApp', headers: { ...auth(), 'content-type': 'application/json' }, body: JSON.stringify({ messaging_product: 'whatsapp', ...body }) });
  return (await r.json()).messages?.[0]?.id;
};
const to = r => r.startsWith('group:') ? { recipient_type: 'group', to: r.slice(6) } : { recipient_type: 'individual', to: r };
const same = (a, b) => a.length === b.length && crypto.timingSafeEqual(a, b);

const cloud = {
  configured: () => Boolean(secret('WHATSAPP_TOKEN') && (process.env.HAYAH_URL || secret('WHATSAPP_APP_SECRET')) && config().whatsapp.phoneNumberId),
  challenge(q) { const v = secret('WHATSAPP_VERIFY_TOKEN'); return v && q.get('hub.mode') === 'subscribe' && same(crypto.createHash('sha256').update(q.get('hub.verify_token') ?? '').digest(), crypto.createHash('sha256').update(v).digest()) ? q.get('hub.challenge') ?? '' : null; },
  verify(raw, headers) {
    const s = secret('WHATSAPP_APP_SECRET'), sig = String(headers['x-hub-signature-256'] ?? ''); if (!s || !sig.startsWith('sha256=')) return false;
    return same(Buffer.from(sig.slice(7), 'hex'), crypto.createHmac('sha256', s).update(raw).digest());
  },
  /** Normalizes a webhook into {messages, statuses}. Only messages for our own number are used. */
  parse(payload) {
    const messages = [], statuses = [];
    for (const ch of (payload.entry ?? []).flatMap(e => e.changes ?? [])) {
      const v = ch.value ?? {}; if (v.metadata?.phone_number_id && v.metadata.phone_number_id !== config().whatsapp.phoneNumberId) continue;
      for (const s of v.statuses ?? []) statuses.push({ ref: s.id, status: s.status, error: s.errors?.[0] && `${s.errors[0].code} ${s.errors[0].title}` });
      for (const m of v.messages ?? []) {
        const media = ['image', 'video', 'document', 'audio'].includes(m.type) ? m[m.type] : null, reply = m.interactive?.button_reply ?? m.button;
        messages.push({ id: m.id, sender: m.from, name: v.contacts?.find(c => c.wa_id === m.from)?.profile?.name ?? '', group: m.group_id ?? '', sentAt: new Date(Number(m.timestamp) * 1000).toISOString(),
          forwarded: Boolean(m.context?.forwarded || m.context?.frequently_forwarded), text: m.text?.body ?? media?.caption ?? '', choice: reply?.id ?? reply?.payload ?? '',
          location: m.location ? { lat: m.location.latitude, lng: m.location.longitude } : null, media: media ? { id: media.id, mime: media.mime_type, name: media.filename ?? '', type: m.type } : null,
          error: m.errors?.[0] ? `${m.errors[0].code} ${m.errors[0].title}` : '' });
      }
    }
    return { messages, statuses };
  },
  async download(mediaId, dest, maxBytes) {
    const info = await (await request(`${base()}/${encodeURIComponent(mediaId)}?phone_number_id=${config().whatsapp.phoneNumberId}`, { headers: auth(), label: 'WhatsApp media' })).json();
    if (info.file_size > maxBytes) throw new PermanentError('File is larger than the allowed size');
    const r = await request(info.url, { headers: auth(), timeout: 600000, label: 'WhatsApp download' });
    await pipeline(Readable.fromWeb(r.body), fs.createWriteStream(dest));
    if (info.sha256 && /^[0-9a-f]{64}$/i.test(info.sha256)) { const h = crypto.createHash('sha256'); for await (const c of fs.createReadStream(dest)) h.update(c); if (h.digest('hex') !== info.sha256.toLowerCase()) throw new Error('Downloaded file is incomplete'); }
  },
  sendText: (r, text) => send({ ...to(r), type: 'text', text: { body: text.slice(0, 4096), preview_url: false } }),
  sendChoice: (r, text, buttons) => send({ ...to(r), type: 'interactive', interactive: { type: 'button', body: { text: text.slice(0, 1024) }, action: { buttons: buttons.slice(0, 3).map(b => ({ type: 'reply', reply: { id: b.id, title: b.title.slice(0, 20) } })) } } }),
  sendTemplate: (r, name, params) => send({ ...to(r), type: 'template', template: { name, language: { code: config().whatsapp.language }, components: [{ type: 'body', parameters: params.map(p => ({ type: 'text', text: String(p).replace(/\s+/g, ' ').slice(0, 900) || '-' })) }] } }),
  async sendMedia(r, file, mime, caption, name) {
    const f = new FormData(); f.set('messaging_product', 'whatsapp'); f.set('type', mime); f.set('file', new Blob([fs.readFileSync(file)], { type: mime }), name || path.basename(file));
    const up = await (await request(`${base()}/${config().whatsapp.phoneNumberId}/media`, { method: 'POST', headers: auth(), body: f, timeout: 300000, label: 'WhatsApp upload' })).json();
    const type = mime.startsWith('video/') ? 'video' : mime.startsWith('image/') ? 'image' : 'document';
    return send({ ...to(r), type, [type]: { id: up.id, caption: caption?.slice(0, 1024), ...(type === 'document' ? { filename: name || path.basename(file) } : {}) } });
  },
};
const PROVIDERS = { cloud };
export const providers = Object.keys(PROVIDERS);
export const whatsapp = () => { const p = PROVIDERS[config().whatsapp.provider]; if (!p) throw new Error('Unknown WhatsApp provider'); return p; };
