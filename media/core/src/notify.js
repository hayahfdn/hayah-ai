import fs from 'node:fs';
import { config, productConfig } from './config.js';
import { get, all, run, insert, update, audit } from './db.js';
import { wake } from './jobs.js';
import { whatsapp } from './whatsapp.js';
import { now, uid, PermanentError, exclusive } from './util.js';

/** Queues one message. The dedupe key makes repeats harmless. */
export function queue(recipient, dedupe, body, kind = 'alert') {
  if (!recipient || !config().notifications.enabled) return;
  insert('outbox', { id: uid('ms_'), dedupe: `${dedupe}|${recipient}`, recipient, kind, body, created_at: now(), run_after: now() }, true) && wake();
}
export const managers = (product, dedupe, text) => {
  const list = product ? productConfig(product).notify.managers : [...new Set(Object.values(config().products).flatMap(p => p.notify.managers))];
  for (const n of list) queue(n, dedupe, { text });
};
export const readyTargets = product => { const p = productConfig(product); return p.groupIds.ready ? ['group:' + p.groupIds.ready] : p.notify.ready; };

/** WhatsApp only allows free-form messages within 24 hours of the person's last message. */
const windowOpen = r => r.startsWith('group:') || Date.parse(get('SELECT last_inbound t FROM employees WHERE phone=?', r)?.t ?? 0) > Date.now() - 23.5 * 3600e3;

export const flush = () => exclusive('outbox', async () => {
  const wa = whatsapp(); let sent = 0, failed = 0, waiting = 0;
  if (!wa.configured()) return { sent, failed, waiting: get("SELECT count(*) n FROM outbox WHERE status IN ('pending','waiting')").n, note: 'WhatsApp is not connected' };
  // A message interrupted mid-send has an unknown outcome, so a person decides instead of risking a duplicate.
  run("UPDATE outbox SET status='unknown', error='Interrupted while sending' WHERE status='sending'");
  for (const m of all("SELECT * FROM outbox WHERE status='waiting' OR (status='pending' AND run_after<=?) ORDER BY created_at, rowid LIMIT 200", now())) {
    const b = JSON.parse(m.body), open = windowOpen(m.recipient), template = config().whatsapp.templates[m.kind === 'ready' ? 'ready' : 'alert'];
    if (!open && !template) { if (m.status !== 'waiting') update('outbox', { status: 'waiting', error: 'Waiting for the person to message first (24-hour rule)' }, { id: m.id }); waiting++; continue; }
    if (!open && m.kind === 'media') { if (m.status !== 'waiting') update('outbox', { status: 'waiting' }, { id: m.id }); waiting++; continue; }
    update('outbox', { status: 'sending', attempts: m.attempts + 1 }, { id: m.id });
    try {
      const ref = !open ? await wa.sendTemplate(m.recipient, template, b.params ?? [b.text])
        : b.file && fs.existsSync(b.file) ? await wa.sendMedia(m.recipient, b.file, b.mime, b.text, b.name)
        : b.buttons ? await wa.sendChoice(m.recipient, b.text, b.buttons) : await wa.sendText(m.recipient, b.text);
      update('outbox', { status: 'sent', provider_ref: ref, sent_at: now(), error: null }, { id: m.id }); sent++;
    } catch (e) {
      const stop = e instanceof PermanentError || m.attempts + 1 >= 6;
      update('outbox', { status: stop ? 'failed' : 'pending', error: e.message, run_after: new Date(Date.now() + 60000 * 2 ** m.attempts).toISOString() }, { id: m.id });
      audit({ workflow: 'WF-14', action: 'send WhatsApp message', result: 'error', error: e.message }); failed++;
    }
  }
  return { sent, failed, waiting };
});
export function messageStatus({ ref, status, error }) {
  if (status !== 'failed') return;
  if (update('outbox', { status: 'failed', error }, { provider_ref: ref })) audit({ workflow: 'WF-01', action: 'WhatsApp delivery', result: 'error', error });
}
