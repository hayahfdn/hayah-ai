// Generates the 14 n8n workflow files. No secret is ever written here: workflows only point to the "HAYAH Core" credential by id.
// Usage: node build.mjs [output folder]   Optional: CORE_URL (default http://media:8080), TIMEZONE (default Asia/Amman)
import fs from 'node:fs';
import path from 'node:path';
const CORE = process.env.CORE_URL || 'http://media:8080', TZ = process.env.TIMEZONE || 'Asia/Amman', OUT = process.argv[2] || path.join(import.meta.dirname, 'workflows'), CRED = { httpHeaderAuth: { id: 'hayahCoreCred001', name: 'HAYAH Core' } };
const wid = n => `hayahWf${String(n).padStart(9, '0')}`;
let count = 0; const uuid = () => { const h = (++count).toString(16).padStart(12, '0'); return `00000000-0000-4000-8000-${h}`; };
const node = (name, type, typeVersion, position, parameters, extra = {}) => ({ parameters, id: uuid(), name, type: `n8n-nodes-base.${type}`, typeVersion, position, ...extra });
const http = (name, pos, method, url, { options = {}, params = {}, retry = true, ...extra } = {}) => node(name, 'httpRequest', 4.2, pos, { method, url: url.startsWith('=') ? '=' + CORE + url.slice(1) : CORE + url, authentication: 'genericCredentialType', genericAuthType: 'httpHeaderAuth', ...params, options }, { credentials: CRED, ...(retry ? { retryOnFail: true, maxTries: 3, waitBetweenTries: 3000 } : {}), ...extra });
const note = (text, h = 300, w = 420) => node('About', 'stickyNote', 1, [-520, -60], { content: text, height: h, width: w });
const call = (name, pos, n, wait = false, inputs) => node(name, 'executeWorkflow', 1.2, pos, { source: 'database', workflowId: { __rl: true, value: wid(n), mode: 'id' }, workflowInputs: { mappingMode: 'defineBelow', value: inputs ?? {}, matchingColumns: [], schema: Object.keys(inputs ?? {}).map(id => ({ id, displayName: id, required: false, defaultMatch: false, display: true, canBeUsedToMatch: true, type: id === 'attempt' ? 'number' : 'string' })), attemptToConvertTypes: false, convertFieldsToString: false }, mode: 'each', options: { waitForSubWorkflow: wait } });
const link = (c, from, to, out = 0) => { const m = (c[from] ??= { main: [] }).main; while (m.length <= out) m.push([]); m[out].push({ node: to, type: 'main', index: 0 }); };
function workflow(n, title, nodes, links, settings = {}) {
  const connections = {}; for (const [a, b, o] of links) link(connections, a, b, o);
  const name = `WF-${String(n).padStart(2, '0')} ${title}`;
  fs.writeFileSync(path.join(OUT, name.replace(/[^\w]+/g, '_') + '.json'), JSON.stringify({ id: wid(n), name, nodes, connections, active: false, settings: { executionOrder: 'v1', timezone: TZ, saveManualExecutions: true, callerPolicy: 'workflowsFromSameOwner', ...(n === 14 ? {} : { errorWorkflow: wid(14) }), ...settings }, tags: [], pinData: {} }, null, 2) + '\n');
}
fs.mkdirSync(OUT, { recursive: true }); for (const f of fs.readdirSync(OUT)) if (/^WF_\d\d_.*\.json$/.test(f)) fs.rmSync(path.join(OUT, f));

// WF-01
workflow(1, 'WhatsApp Message Receiver', [
  note('## WF-01 WhatsApp Message Receiver\n**Does:** receives every WhatsApp webhook, has the signature checked, stores each message once.\n**Input:** Meta webhook (raw body and signature).\n**Output:** number of new and repeated messages. New ones start WF-02.\n**Errors:** a wrong signature gets 401. If the service is down WhatsApp gets 503 and sends the message again later.'),
  node('WhatsApp message', 'webhook', 2, [0, 0], { httpMethod: 'POST', path: 'whatsapp', responseMode: 'responseNode', options: { rawBody: true } }, { webhookId: 'hayah-whatsapp-post' }),
  http('Check signature and store', [240, 0], 'POST', '/internal/whatsapp', { retry: false, onError: 'continueErrorOutput', params: { sendHeaders: true, headerParameters: { parameters: [{ name: 'x-hub-signature-256', value: "={{ $json.headers['x-hub-signature-256'] || '' }}" }] }, sendBody: true, contentType: 'binaryData', inputDataFieldName: 'data' }, options: { timeout: 20000, response: { response: { fullResponse: true, neverError: true } } } }),
  node('Answer WhatsApp', 'respondToWebhook', 1.1, [480, -80], { respondWith: 'text', responseBody: "={{ $json.statusCode === 200 ? 'OK' : 'refused' }}", options: { responseCode: '={{ $json.statusCode }}' } }),
  node('Ask WhatsApp to try later', 'respondToWebhook', 1.1, [480, 120], { respondWith: 'text', responseBody: 'unavailable', options: { responseCode: 503 } }),
  node('Any new messages?', 'if', 2, [720, -80], { conditions: { options: { caseSensitive: true, leftValue: '', typeValidation: 'loose' }, conditions: [{ id: 'c1', leftValue: '={{ $json.body.added ?? 0 }}', rightValue: 0, operator: { type: 'number', operation: 'gt' } }], combinator: 'and' }, options: {} }),
  call('Start WF-02', [960, -80], 2),
  node('WhatsApp verification', 'webhook', 2, [0, 320], { httpMethod: 'GET', path: 'whatsapp', responseMode: 'responseNode', options: {} }, { webhookId: 'hayah-whatsapp-get' }),
  http('Check verify token', [240, 320], 'GET', "=/internal/whatsapp?{{ Object.entries($json.query).map(([k, v]) => encodeURIComponent(k) + '=' + encodeURIComponent(v)).join('&') }}", { retry: false, options: { timeout: 10000, response: { response: { fullResponse: true, neverError: true } } } }),
  node('Return challenge', 'respondToWebhook', 1.1, [480, 320], { respondWith: 'text', responseBody: "={{ $json.body.challenge ?? 'refused' }}", options: { responseCode: '={{ $json.statusCode }}' } }),
], [['WhatsApp message', 'Check signature and store'], ['Check signature and store', 'Answer WhatsApp', 0], ['Check signature and store', 'Ask WhatsApp to try later', 1], ['Answer WhatsApp', 'Any new messages?'], ['Any new messages?', 'Start WF-02', 0], ['WhatsApp verification', 'Check verify token'], ['Check verify token', 'Return challenge']]);

// WF-02
const STEPS = [['validate', 3, 'Google Sheets Project Validation'], ['gps', 4, 'GPS and Google Maps Processing'], ['duplicate', 5, 'Duplicate Location Detection'], ['inspect', 6, 'AI Media Inspection'], ['archive', 7, 'Google Drive Raw Media Archival'], ['plan', 8, 'Claude Editing Orchestration'], ['render', 9, 'FFmpeg Video Rendering'], ['qc', 10, 'Final Video Quality Control'], ['publish', 11, 'Final Media Upload and WhatsApp Notification'], ['deliver', 12, 'Delivery Confirmation']];
const fields = ['jobId', 'step', 'product', 'projectId', 'attempt'];
workflow(2, 'Project Identification and Data Extraction', [
  note('## WF-02 Project Identification and Data Extraction\n**Does:** reads Project ID, product, attachments, location, sender and time from stored messages, groups them by project, then sends each project to its next workflow.\n**Runs:** every minute, after each new message, and whenever a step finishes.\n**Output:** one call to WF-03 to WF-12 for each piece of work.\n**Errors:** messages without an ID or from unknown numbers go to manual review. Failed messages are tried again.', 340),
  node('Every minute', 'scheduleTrigger', 1.2, [0, -160], { rule: { interval: [{ field: 'minutes', minutesInterval: 1 }] } }),
  node('Work is waiting', 'webhook', 2, [0, 20], { httpMethod: 'POST', path: 'hayah-wake', authentication: 'headerAuth', responseMode: 'onReceived', options: {} }, { webhookId: 'hayah-wake', credentials: CRED }),
  node('Called by WF-01', 'executeWorkflowTrigger', 1.1, [0, 200], { inputSource: 'passthrough' }),
  http('Read messages and group by project', [260, 20], 'POST', '/internal/events/process', { executeOnce: true, options: { timeout: 900000 } }),
  http('Take waiting work', [500, 20], 'POST', '/internal/jobs/claim', { executeOnce: true, retry: false, options: { timeout: 60000 } }),
  http('Send waiting messages', [500, 200], 'POST', '/internal/outbox', { executeOnce: true, retry: false, options: { timeout: 900000 } }),
  node('One item per project', 'splitOut', 1, [740, 20], { fieldToSplitOut: 'jobs', options: {} }),
  node('Which step?', 'switch', 3, [980, 20], { rules: { values: STEPS.map(([s, n]) => ({ conditions: { options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' }, conditions: [{ id: `s${n}`, leftValue: '={{ $json.step }}', rightValue: s, operator: { type: 'string', operation: 'equals' } }], combinator: 'and' }, renameOutput: true, outputKey: `WF-${String(n).padStart(2, '0')}` })) }, options: {} }),
  ...STEPS.map(([, n, t], i) => call(`WF-${String(n).padStart(2, '0')} ${t}`, [1280, -560 + i * 130], n, false, Object.fromEntries(fields.map(f => [f, `={{ $json.${f} }}`])))),
], [['Every minute', 'Read messages and group by project'], ['Work is waiting', 'Read messages and group by project'], ['Called by WF-01', 'Read messages and group by project'], ['Read messages and group by project', 'Take waiting work'], ['Read messages and group by project', 'Send waiting messages'], ['Take waiting work', 'One item per project'], ['One item per project', 'Which step?'], ...STEPS.map(([, n, t], i) => ['Which step?', `WF-${String(n).padStart(2, '0')} ${t}`, i])], { saveDataSuccessExecution: 'none' });

// WF-03 to WF-12
const ABOUT = {
  3: ['Finds the Project ID in the business sheet, saves the project and fills the empty receipt date.', 'Unknown or repeated IDs are never created. They go to manual review and the team is told.', 'WF-04'],
  4: ['Validates the coordinates and saves the exact Google Maps link under the Project ID.', 'A missing location is reported. Work goes on, but delivery stays blocked.', 'WF-05, or WF-06 when there is no location yet'],
  5: ['Compares the location with every saved project. The distance is a setting (50 m at first).', 'A close location alerts the managers with the other ID and the distance. Nothing is rejected automatically.', 'WF-06'],
  6: ['Checks files for damage, takes frames from the videos and has Claude compare them with the checklist of the product.', 'Incomplete, doubtful or damaged material stops here. The team gets the list of missing stages.', 'WF-07 when approved'],
  7: ['Uploads the untouched originals, location and inspection report to the project folder in Drive.', 'Cut uploads continue where they stopped. The same file is never uploaded twice.', 'WF-08'],
  8: ['Claude chooses the clips. The timeline is checked against the real files.', 'An invalid timeline is sent back to Claude up to two times.', 'WF-09'],
  9: ['FFmpeg renders the final video from the timeline and the approved template.', 'One render at a time. An interrupted render starts again.', 'WF-10'],
  10: ['Plays the whole file and checks size, length, sound and black parts.', 'The first video of a template waits for a manager. A failed check stops the project.', 'WF-11'],
  11: ['Uploads the final video and certificate and tells the delivery team.', 'Release waits for location, approval of a close location, and certificate.', 'Waits for delivery'],
  12: ['Records the real time of the delivery message and marks the project as delivered.', 'Repeated, forwarded, early and unknown confirmations never change the record.', 'Finished'],
};
for (const [step, n, title] of STEPS) {
  const [does, errors, next] = ABOUT[n], heavy = ['inspect', 'archive', 'render', 'qc', 'publish'].includes(step), run = title.length > 40 ? 'Run step' : title;
  workflow(n, title, [
    note(`## WF-${String(n).padStart(2, '0')} ${title}\n**Does:** ${does}\n**Input:** jobId, product, projectId.\n**Output:** outcome (ok, review, retry, failed) and the next step.\n**Next:** ${next}.\n**Errors:** ${errors} Temporary failures are repeated automatically, up to 5 times.`, 340),
    node('Project from WF-02', 'executeWorkflowTrigger', 1.1, [0, 0], { workflowInputs: { values: fields.map(name => ({ name, type: name === 'attempt' ? 'number' : 'string' })) } }),
    http(run, [260, 0], 'POST', '=/internal/jobs/{{ $json.jobId }}/run', { options: { timeout: heavy ? 2700000 : 600000 }, retry: true }),
    node('Result', 'switch', 3, [500, 0], { rules: { values: [['ok', 'Done'], ['review', 'Needs a person'], ['retry', 'Will be tried again'], ['failed', 'Stopped']].map(([v, k]) => ({ conditions: { options: { caseSensitive: true, leftValue: '', typeValidation: 'strict' }, conditions: [{ id: v, leftValue: '={{ $json.outcome }}', rightValue: v, operator: { type: 'string', operation: 'equals' } }], combinator: 'and' }, renameOutput: true, outputKey: k })) }, options: { fallbackOutput: 'none' } }),
    node('Done', 'noOp', 1, [760, -220], {}), node('Waiting in manual review', 'noOp', 1, [760, -70], {}), node('Repeats automatically', 'noOp', 1, [760, 80], {}), node('Managers were told', 'noOp', 1, [760, 230], {}),
  ], [['Project from WF-02', run], [run, 'Result'], ['Result', 'Done', 0], ['Result', 'Waiting in manual review', 1], ['Result', 'Repeats automatically', 2], ['Result', 'Managers were told', 3]]);
}

// WF-13
workflow(13, 'Management Dashboard Synchronization', [
  note('## WF-13 Management Dashboard Synchronization\n**Does:** copies projects, activity and errors to the system spreadsheet, reads new projects from the business sheet, sends the daily list of overdue projects, and makes a daily backup.\n**Errors:** nothing is marked as copied until Google confirms it, so the next run continues.', 260),
  node('Every 10 minutes', 'scheduleTrigger', 1.2, [0, -200], { rule: { interval: [{ field: 'minutes', minutesInterval: 10 }] } }), http('Update system spreadsheet', [280, -200], 'POST', '/internal/sync', { options: { timeout: 600000 } }),
  node('Every hour', 'scheduleTrigger', 1.2, [0, -20], { rule: { interval: [{ field: 'hours', hoursInterval: 1, triggerAtMinute: 5 }] } }), http('Read new projects', [280, -20], 'POST', '/internal/import', { options: { timeout: 600000 } }),
  node('Every day at 09:00', 'scheduleTrigger', 1.2, [0, 160], { rule: { interval: [{ field: 'days', daysInterval: 1, triggerAtHour: 9, triggerAtMinute: 0 }] } }), http('Report overdue projects', [280, 160], 'POST', '/internal/overdue', { options: { timeout: 60000 } }),
  node('Every day at 03:00', 'scheduleTrigger', 1.2, [0, 340], { rule: { interval: [{ field: 'days', daysInterval: 1, triggerAtHour: 3, triggerAtMinute: 0 }] } }), http('Backup', [280, 340], 'POST', '/internal/backup', { options: { timeout: 900000 } }),
], [['Every 10 minutes', 'Update system spreadsheet'], ['Every hour', 'Read new projects'], ['Every day at 09:00', 'Report overdue projects'], ['Every day at 03:00', 'Backup']]);

// WF-14
workflow(14, 'Error Handling and Notifications', [
  note('## WF-14 Error Handling and Notifications\n**Does:** records every n8n error, tells the managers, returns interrupted work to the queue, and sends waiting WhatsApp messages every minute.\n**Errors:** an unsent message stays in the queue and is visible in the dashboard.', 240),
  node('A workflow failed', 'errorTrigger', 1, [0, 0], {}),
  http('Record and alert', [280, 0], 'POST', '/internal/errors', { params: { sendBody: true, specifyBody: 'json', jsonBody: "={{ JSON.stringify({ workflow: $json.workflow?.name, node: $json.execution?.lastNodeExecuted ?? $json.trigger?.error?.node?.name, message: $json.execution?.error?.message ?? $json.trigger?.error?.message, executionId: $json.execution?.id }) }}" }, options: { timeout: 30000 } }),
  node('Every minute', 'scheduleTrigger', 1.2, [0, 200], { rule: { interval: [{ field: 'minutes', minutesInterval: 1 }] } }), http('Send waiting messages', [280, 200], 'POST', '/internal/outbox', { retry: false, options: { timeout: 900000 } }),
], [['A workflow failed', 'Record and alert'], ['Every minute', 'Send waiting messages']], { saveDataSuccessExecution: 'none' });
console.log(fs.readdirSync(OUT).filter(f => f.endsWith('.json')).length, 'workflows written to', OUT);
