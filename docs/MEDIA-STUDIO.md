# Media studio (مونتاج المشاريع)

Footage intake, inspection, editing and quality check for wells and sacrifices. It lives in `media/` and runs as two extra
containers: `media` (Node, FFmpeg, its own small SQLite file) and `media-n8n` (n8n, which starts every step). They are **off** until
`media/setup.sh` is run on the server. While off there is no menu entry and nothing of the running system changes.

## How it joins HAYAH
| Subject | Rule |
|---|---|
| Orders | HAYAH's database is the source. The studio reads orders by internal id, without prices or costs. It never creates one. |
| Sign-in | The HAYAH login. `/media-studio` gets a one-minute pass that works once. Blocking a person in HAYAH ends their access within five minutes. |
| Roles | Super admin: everything. Operations manager: decisions. Team member: upload and view. Nobody else. |
| Finished video | Arrives in Final videos as "ready for delivery". A video that a person uploaded, or one already sent, is never replaced. |
| Delivery | The team's message makes a pending confirmation with the message's own time. A manager approves it in HAYAH. |
| Claude | HAYAH's key and monthly limit. Every use is added to this month's AI cost. At the limit, work waits with a clear message. |
| WhatsApp | Meta calls HAYAH's webhook only. Messages of `HAYAH_MEDIA_WHATSAPP_PHONE_ID` go to the studio, all others stay as before. |
| Google Drive | The same `secrets/google-oauth-token.json`. Without it files stay on the server and are archived when Drive is connected. |
| Number changes | The media follows the order, also when two orders swap numbers. |

Water supply is not linked yet: final videos have no water supply column.

## Switching on
1. The server needs at least 4 GB of memory. One full-size video takes about 1.9 GB (measured), and `setup.sh` stops on a smaller server.
2. `sudo /opt/hayah/media/setup.sh`. It keeps a copy of `.env`, adds random keys, starts both containers and loads the 14 workflows.
3. In HAYAH open مونتاج المشاريع, then الإعدادات: phone numbers of employees, managers and the delivery team, then music and closing video.
4. The first finished video waits for a manager's approval. After any change to the video design the next one waits again.

Run `setup.sh` again after a change in `media/n8n/workflows`. Other changes arrive with the normal update.
Switch off: `sudo /opt/hayah/media/setup.sh --off`. The data is kept.
n8n editor: `ssh -L 5678:127.0.0.1:5678 <server>`, then http://localhost:5678.

## Backup
The studio copies its own database every night (14 kept in its volume) and to Drive when Drive is connected. Original footage is only
safe outside the server once Drive is connected. Keep a copy of `.env`: without `HAYAH_MEDIA_MASTER_KEY` the saved WhatsApp token cannot be read.

## Tests
- `backend/tests/test_media_studio.py`: the HAYAH side.
- `media/test/joined.mjs`: the real API, worker, database, nginx file and studio together, with stand-ins for WhatsApp, Google and Claude.
- `media/test/e2e.mjs`: the studio on its own with a Google Sheet. Real accounts were not used in any of them.
