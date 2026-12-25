# Finance workbook and "Edit with a prompt"

## Pages (menu: Workbook / دفتر الحسابات, managers only)
Tabs at the bottom, like the Excel file:
Financial Summary · Wise · Pak 1–5 · Nepal 1–3 · Bangladesh 1 · Mohammed · Ghazi · Haya Cliq · one tab per month of wells · Tanzania 1 · one tab per month of sacrifices.

- **Financial Summary** – headline numbers, monthly chart, sales/profit by month (wells and sacrifices), contractor payments (invoiced / paid / owed / % paid, subtotal per country), ads by channel, operating expenses, bank and partner accounts, this month vs last month to the same day. Everything is calculated from the database.
- **Contractor tab** – the contractor's wells and sacrifices (editable), its payments, and invoiced/paid/owed. Invoiced = sum of the *cost* of its wells and sacrifices.
- **Wise** – every money row with a running balance.
- **Partner tabs** – taken from company, spent on company, withdrawn, start-up loans, and "still with partner" (= taken − spent).
- **Month tabs** – wells or sacrifices whose order date is in that month, with a totals row. Green = delivered, pink = not yet.

New tabs appear by themselves: add a contractor in Contractors, or add a row with a new month.
`python -m app.cli setup-workbook` creates the standard tabs (safe to repeat; the migration does not insert data).

## Rules
- Money rows are never deleted. A wrong row is **voided** with a reason and stays in history.
- Every edit is validated, versioned (two people can't overwrite each other) and written to the audit log.
- Delivery: a manager typing a delivery date in a sheet records a delivery confirmation and approves it in their name (audited). Construction completion never sets delivery.
- Contractors, maintenance staff and viewers cannot see the finance pages.

## Edit with a prompt (Ctrl+K, managers only)
1. Type what to change, in Arabic or English.
2. Claude proposes changes. The server checks each one with the same validation as the pages and shows before → after. **Nothing is saved yet.**
3. Press Apply. All changes are saved together (all or nothing) through the normal audited code. If someone changed the same row in the meantime, nothing is applied.

Guard rails enforced by the server, not by the AI: only edit/add/void operations exist (no delete); delivery can't be changed by a prompt; a new Well ID or sacrifice number must be written in the prompt itself; contractors/accounts must match an existing code.

**Setup (needs approval – paid API):** set `HAYAH_ANTHROPIC_API_KEY` on the server and turn AI on in Settings. Model `claude-opus-5-5` (change with `HAYAH_ANTHROPIC_MODEL`). Each request is costed (`HAYAH_ANTHROPIC_INPUT_USD_PER_MTOK`/`_OUTPUT_`, default $4/$20 per million tokens; a typical request is about $0.02) and stops when the monthly AI budget (default $100) is reached. Until the key is added the button explains what is missing and the sheets work normally.

## Replace all imported data with a new workbook (Settings → Import workbook, super admin only)

For loading a newer copy of the Excel workbook over the data earlier imports loaded
(`POST /api/admin/import-workbook/replace`, `app/services/workbook_replace.py`).

1. **Preview** (saves nothing): counts of what is updated, kept and added, the wells and
   sacrifices kept and why, the hand edits the new file will overwrite, and renumbering to check.
2. **Apply**: type `REPLACE` (or `استبدال`). A database backup is written first
   (`app/services/backup.py`: `pg_dump` file plus a JSON copy of every table, in `<data>/backups`,
   downloadable from the page). If no backup can be written, nothing changes.

Rules:
* **No well, sacrifice or سقيا is ever deleted** (Hayah, 24 Dec 2026). One that is not in the file stays as
  it is, under its number, and is listed.
* **Existing numbers change only when agreed.** If the file gives an order another number, the preview lists
  the change and the upload is refused (409) unless the box is ticked (`allow_moves`). The page also lists
  the numbers the last upload changed.
* **سقيا follow Shopify, not the file**: number, name, quantity and price stay as Shopify made them. The file
  only fills in the cost and dates, when the order has the same number of سقيا in both. A cell that names two
  orders (`#1640, #1641`) is skipped and listed. Rows without a Shopify number (cash) still come from the file.
* Same number in the new file → **updated in place** (same record, so plaque, certificate, contract and
  invoice number, final video, tasks, chats, Shopify link, photos and history stay linked). An empty cell
  never wipes a value; notes typed in the system are kept; a new delivery date is recorded as approved.
* Money rows from earlier imports are replaced by the new file's money rows. A row matched to a Wise payment
  moves its match to the identical new row (same date, kind, direction, account, amount, reference), or is kept.
* The earlier imports are marked removed (`workbook.import_removed` with `replaced_by`), and the replace is
  logged as a new `workbook.import`, so it can itself be removed or replaced later. Full copies of the
  replaced money rows are in the audit log (`workbook.replace_deleted`).

Restore a backup on the server if ever needed:
`docker compose exec -T db pg_restore --clean --if-exists -U hayah -d hayah < hayah-…-before-replace.dump`

## Restore orders an upload deleted (24 Dec 2026)

Settings → Import workbook shows «طلبات شوبيفاي ناقصة من النظام» when a Shopify order from #1640 on lost its well,
sacrifice or سقيا (`app/services/restore_deleted.py`, `GET …/missing`, `POST …/restore`). Preview, then restore: a backup
is written, the records come back from the audit log's copy (or from the Shopify order), and numbers follow the
order of the Shopify orders again. Nothing is deleted.

The same card shows «أرقام سقيا في غير مكانها» when a سقيا of an order before #1640 is numbered after the old ones, or
an order has a second copy (#1319 stood at 113 and again at 149, so #1640 started after it). The fix puts an old one
back in its free place, lets #1640 and later follow the old ones without a jump, and puts copies last. A copy
is deleted only when a manager ticks it, and never when its plaque was saved or sent. The Shopify sync now links a
سقيا that came from the workbook instead of making a second one.

#1640 and #1641 are one سقيا (Hayah, 25 Dec 2026: "#1640 all of them 138, do not mention #1641"), as in the workbook:
4000 boxes, shown as #1640 (`ONE_SUQYA` in `restore_deleted.py`). The fix joins their rows and keeps every row in the
audit log. The numbers after it follow the Shopify orders: #1674 = 139 to 141, #1675 = 142, #1709 = 143. The wells and
sacrifices of #1641 are not touched. The Shopify sync applies this list by itself, once (`apply_list`), after a backup,
and only when the result is exactly the list. Otherwise nothing changes, and the card on the page «مشاريع السُقيا» (super
admin) shows the preview and the fix. The card there also lists copies, which are deleted only when ticked.

## Orders and numbers follow the workbook (13 Dec 2026)

Hayah: the system's orders (wells, sacrifices, سقيا) must match the workbook, and new orders continue
from the workbook's numbering.

- Sheets are found by name: any month name (`Dec`, `Jan` …) is wells, `S ` + month is sacrifices,
  `Su ` + month is سقيا. The year comes from the sheet's order dates.
- New columns read: `Shopify` (order number, all three kinds), `ملاحظات` on well sheets, `رقم الهاتف`
  on sacrifice sheets. سقيا rows keep quantity, price, cost (managers only), received and delivery dates.
- **Replace all imported data** first moves every well and sacrifice to the workbook number of its
  Shopify order (`app/services/workbook_align.py`), when the moves were agreed to (see above). Records the
  workbook does not have keep their number. Then Shopify and hand-typed orders that are in the workbook take
  the workbook's values too (they are never deleted by a replace). The preview lists every number change.
- Next numbers: wells and sacrifices are always highest + 1; the سقيا counter is reset to the highest
  سقيا after a replace.
