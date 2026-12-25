"""The system's orders follow the Excel workbook (Hayah, 13 Dec 2026): Dec / S Dec / Su sheets are read,
Shopify orders move to the workbook's numbers, and new numbers continue after the sheet."""
from datetime import date
from decimal import Decimal

import openpyxl
import pytest
from sqlalchemy import select

WELL_HDR = ["الرقم", "تاريخ الطلب", "اسم البئر", "تاريخ الاستلام", "تاريخ التسليم", "المقاول", "نوع البئر", "التكلفة",
            "سعر البيع", "الربح", "طريقة الدفع", "الإضافات", "مصدر الشراء", "Shopify", "ملاحظات"]
SAC_HDR = ["الرقم", "تاريخ الطلب", "اسم الأضحية", "تاريخ الاستلام", "تاريخ التسليم", "المقاول", "نوع الأضحية", "التكلفة",
           "سعر البيع", "الربح", "طريقة الدفع", "الإضافات", "مصدر الشراء", "Shopify", "ملاحظات", "رقم الهاتف", None,
           "ملخص حسب نوع الأضحية"]
SU_HDR = ["الرقم", "تاريخ الطلب", "اسم السقيا", "تاريخ الاستلام", "تاريخ التسليم", "عدد العبوات", "التكلفة", "سعر البيع",
          "الربح", "طريقة الدفع", "الإضافات", "مصدر الشراء", "Shopify", "ملاحظات"]


def _book(path):
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "Dec"
    ws.append(WELL_HDR)
    ws.append([1003, date(2026, 12, 1), "Well of #1400", None, None, "Pak 1", "يدوي", 70, 240, 170, None, None, "Google", "#1400", "call back"])
    ws.append([1004, date(2026, 12, 1), "Well of #1339", date(2026, 12, 8), date(2026, 12, 10), "Pak 1", "متوسط", 180, 499, 319,
               None, None, "Facebook Ads", 1339, None])
    s = wb.create_sheet("S Dec")
    s.append(SAC_HDR)
    s.append([2999, date(2026, 12, 1), "Sheep of #1339", None, None, "TZ 1", "خروف", 42, 99, 57, None, None, "Lina", "#1339",
              "صدقة", 971501234567, None, "خروف"])
    q = wb.create_sheet("Su Dec ")  # trailing space as in Hayah's file
    q.append(SU_HDR)
    q.append([126, date(2026, 12, 7), "متبرع أول", None, None, 500, 69, 99, 30, None, None, "Insta Ads", "#1451", None])
    q.append([127, date(2026, 12, 7), "متبرع ثاني حفظه الله", None, date(2026, 12, 9), 500, 69, 99, 30, None, None, "Insta Ads", "#1454", None])
    q.append([128, date(2026, 12, 7), "متبرع ثاني", None, None, 500, 69, 99, 30, "Card", None, "Insta Ads", "#1454", None])
    wb.create_sheet("Summary").append(["not an order sheet"])
    wb.save(path)


def test_reader_finds_dec_sacrifice_and_suqya_sheets(tmp_path):
    from app.services.workbook_xlsx import month_sheets, read_workbook
    assert month_sheets(["Dec", "S Dec", "Su Nov", "Sep ", "Summary", "S MAY", "Jan"]) == {
        "wells": [("Dec", 12), ("Sep", 9), ("Jan", 1)], "sacrifices": [("S Dec", 12), ("S MAY", 5)], "suqya": [("Su Nov", 11)]}
    _book(tmp_path / "b.xlsx")
    d = read_workbook(tmp_path / "b.xlsx")
    assert [w["well_id"] for w in d["wells"]] == [1003, 1004]
    assert d["wells"][1]["shopify_order"] == "#1339" and d["wells"][0]["notes"] == ["call back"]
    assert d["wells"][0]["month"] == "2026-12"
    s = d["sacrifices"][0]
    assert (s["sacrifice_no"], s["shopify_order"], s["customer_phone"], s["intention"]) == (2999, "#1339", "971501234567", "صدقة")
    assert [q["suqya_no"] for q in d["suqya"]] == [126, 127, 128]
    q = d["suqya"][2]
    assert (q["quantity"], q["sale_price"], q["cost"], q["shopify_order"]) == (500, Decimal("99"), Decimal("69"), "#1454")
    assert "Payment: Card" in q["notes"]


@pytest.fixture
def system(client, seeded, db):
    """What the live system can look like: orders that came from Shopify got the system's own numbers."""
    from app.models import Suqya, User
    from app.services import finance as fin, projects as psvc, suqya as qsvc
    admin = db.scalar(select(User).where(User.email == "admin@hayah.local"))
    psvc.create_project(db, {"well_id": 1003, "customer_name": "Shopify #1339", "shopify_order": "#1339"}, actor=None, source="shopify")
    psvc.create_project(db, {"well_id": 1004, "customer_name": "Shopify #1400", "shopify_order": "#1400"}, actor=None, source="shopify")
    psvc.create_project(db, {"well_id": 1007, "customer_name": "Not in the sheet", "shopify_order": "#1445"}, actor=None, source="shopify")
    fin.create_sacrifice(db, {"sacrifice_no": 3001, "donor_name": "Shopify sheep", "shopify_order": "#1339"}, actor=None, source="shopify")
    a = qsvc.create(db, {"donor_name": "متبرع", "shopify_order": "#1454"}, no=5, actor_label="Shopify")
    qsvc.create(db, {"donor_name": "متبرع 2", "shopify_order": "#1454"}, no=6, actor_label="Shopify")
    a.design = {"suqya_no": "5", "name": "متبرع"}
    db.commit()
    return {"admin": admin, "suqya_ids": [s.id for s in db.scalars(select(Suqya).order_by(Suqya.suqya_no))]}


def test_replace_moves_shopify_orders_to_the_workbook_numbers(system, db, tmp_path):
    from app.models import Project, Sacrifice, Suqya
    from app.services import renumber, suqya as qsvc, workbook_replace as wr
    from app.services.workbook_xlsx import read_workbook
    _book(tmp_path / "b.xlsx")
    data = read_workbook(tmp_path / "b.xlsx")
    rep = wr.replace_all(db, data, actor=system["admin"], file="b.xlsx")
    wr.finish(db, rep, actor=system["admin"], backup={"files": []})
    db.commit()

    wells = {p.well_id: p for p in db.scalars(select(Project).where(Project.is_sample.is_(False)))}
    assert wells[1004].shopify_order == "#1339" and wells[1004].customer_name == "Well of #1339"   # swapped with 1003
    assert wells[1003].shopify_order == "#1400" and wells[1003].customer_name == "Well of #1400"
    assert wells[1004].sale_amount == Decimal("499") and wells[1004].delivery_date == date(2026, 12, 10)
    assert set(wells) == {1003, 1004, 1007}                # #1445 is not in the sheet: kept under its number (24 Dec 2026)
    moves = {(m["from"], m["to"]) for m in rep["numbers"]["wells"]["moves"]}
    assert moves == {(1003, 1004), (1004, 1003)}

    sac = db.scalar(select(Sacrifice).where(Sacrifice.sacrifice_no == 2999))
    assert sac.donor_name == "Sheep of #1339" and sac.customer_phone == "971501234567" and sac.intention == "صدقة"
    assert renumber.next_sacrifice_no(db) == 3000

    # سقيا follow Shopify (24 Dec 2026): #1454 keeps its numbers and names, the sheet only adds the cost and dates
    q = {s.suqya_no: s for s in db.scalars(select(Suqya))}
    assert set(q) == {5, 6, 126}
    assert [q[5].id, q[6].id] == system["suqya_ids"] and q[5].design["suqya_no"] == "5"
    assert (q[5].donor_name, q[5].quantity, q[5].sale_price) == ("متبرع", 100, None)
    assert q[5].delivery_date == date(2026, 12, 9) and q[5].cost == q[6].cost == Decimal("69")
    assert q[126].shopify_order == "#1451"                 # an order the system does not have is added
    assert qsvc.next_no(db) == 127
    assert rep["suqya"] == {"added": [126], "updated": [5, 6], "skipped": []}


def test_second_replace_changes_nothing(system, db, tmp_path):
    from app.services import workbook_replace as wr
    from app.services.workbook_xlsx import read_workbook
    _book(tmp_path / "b.xlsx")
    data = read_workbook(tmp_path / "b.xlsx")
    for i in range(2):
        rep = wr.replace_all(db, data, actor=system["admin"], file=f"b{i}.xlsx")
        wr.finish(db, rep, actor=system["admin"], backup={"files": []})
        db.commit()
    assert all(not v["moves"] for v in rep["numbers"].values())
    assert rep["suqya"] == {"added": [], "updated": [], "skipped": []}


LEDGER_HDR = ["الرقم", "التاريخ ", "رقم البئر ", "نوع البئر", "التكلفة ", "المدفوعات $ ", "الرصيد"]


def _ledgers(path, *, old_tz_name=False):
    _book(path)
    wb = openpyxl.load_workbook(path)
    for name, rows in (("Pak 1", [[1, date(2026, 12, 1), 1003, "يدوي", 70, None, 70], [2, date(2026, 12, 1), 1004, "متوسط", 180, None, 250]]),
                       ("Bang 2", []),
                       ("SA 1", [[1, date(2026, 12, 7), 126, "500 عبوة", 69, None, 69], [2, date(2026, 12, 7), 127, "500 عبوة", 60, None, 129],
                                 [3, date(2026, 12, 8), None, "دفعة", None, 50, 79]]),
                       ("Ahmed Masri" if old_tz_name else "TZ 1", [[1, date(2026, 12, 1), 2999, "خروف", 42, None, 42]]),
                       ("Receipts Pak 1", [[1, date(2026, 12, 1), 1003, "يدوي", 999, None, 999]])):
        ws = wb.create_sheet(name)
        ws.append(LEDGER_HDR)
        for r in rows:
            ws.append(r)
    if not old_tz_name:  # an old copy left in the file must not be read twice
        ws = wb.create_sheet("Ahmed Masri")
        ws.append(LEDGER_HDR)
        ws.append([1, date(2026, 12, 1), 2999, "خروف", 42, None, 42])
    wb.save(path)


def test_reader_finds_new_ledger_sheets(tmp_path):
    """Bang 2, SA 1 (the سقيا supplier) and TZ 1 (renamed from Ahmed Masri) are read (Hayah, 17 Dec 2026)."""
    from app.services.workbook_xlsx import ledger_sheets, read_workbook
    assert ledger_sheets(["Pak 1", "Bang 2", "SA 1", "TZ 1", "Ahmed Masri", "Receipts Pak 1", "Pak 6"]) == \
        ["Pak 1", "Bang 2", "SA 1", "TZ 1", "Pak 6"]
    assert ledger_sheets(["Pak 1", "Ahmed Masri"]) == ["Pak 1", "Ahmed Masri"]
    _ledgers(tmp_path / "b.xlsx")
    d = read_workbook(tmp_path / "b.xlsx")
    costs = {(c["contractor"], c["kind"], c["id"]) for c in d["ledger_costs"]}
    assert costs == {("PAK1", "well", 1003), ("PAK1", "well", 1004), ("SA1", "suqya", 126), ("SA1", "suqya", 127),
                     ("TZ1", "sacrifice", 2999)}
    probs = [p["problem"] for p in d["problems"]]
    assert any("suqya 127" in p and "$69" in p and "$60" in p for p in probs)  # cost differs from the Su sheet
    assert not any("Ahmed Masri" in p["where"] for p in d["problems"])
    pay = [t for t in d["transactions"] if t.get("contractor") == "SA1"]
    assert [(t["kind"], t["amount"]) for t in pay] == [("contractor_payment", Decimal("50"))]
    _ledgers(tmp_path / "c.xlsx", old_tz_name=True)
    d2 = read_workbook(tmp_path / "c.xlsx")
    assert ("TZ1", "sacrifice", 2999) in {(c["contractor"], c["kind"], c["id"]) for c in d2["ledger_costs"]}


def test_upload_creates_ledger_contractors_and_suqya_supplier_balance(system, db, tmp_path):
    from app.models import Contractor
    from app.services import finance as fin, workbook_replace as wr
    from app.services.workbook_xlsx import read_workbook
    _ledgers(tmp_path / "b.xlsx")
    rep = wr.replace_all(db, read_workbook(tmp_path / "b.xlsx"), actor=system["admin"], file="b.xlsx")
    wr.finish(db, rep, actor=system["admin"], backup={"files": []})
    db.commit()
    sa = db.scalar(select(Contractor).where(Contractor.code == "SA1"))
    assert sa is not None and sa.country == "Saudi Arabia"
    tot = fin.contractor_ledger(db, sa)["totals"]
    assert (tot["invoiced"], tot["paid"], tot["owed"]) == (207.0, 50.0, 157.0)   # 3 سقيا × $69, one $50 payment



def test_upload_never_deletes_and_suqya_follow_shopify(system, db, tmp_path):
    """Hayah, 24 Dec 2026: never delete projects or change their order; سقيا as on Shopify, not as in the sheet.
    The live sheet had two orders in one cell ("#1640, #1641"): read as order 16401641, it made every newer order deletable."""
    from app.models import Project, Sacrifice, Suqya
    from app.services import finance as fin, projects as psvc, suqya as qsvc, workbook_replace as wr
    from app.services.workbook_xlsx import read_workbook
    psvc.create_project(db, {"well_id": 1008, "customer_name": "New from Shopify", "shopify_order": "#1700"}, actor=None, source="shopify")
    fin.create_sacrifice(db, {"sacrifice_no": 3100, "donor_name": "New sheep", "shopify_order": "#1701"}, actor=None, source="shopify")
    for no, order in ((138, "#1650"), (139, "#1650"), (140, "#1651"), (141, "#1674"), (142, "#1709")):
        qsvc.create(db, {"donor_name": f"Shopify {no}", "shopify_order": order}, no=no, actor_label="Shopify")
    db.commit()

    _book(tmp_path / "b.xlsx")
    wb = openpyxl.load_workbook(tmp_path / "b.xlsx")
    day = date(2026, 12, 18)
    for no, name, order in ((138, "Two orders", "#1650, #1651"), (139, "Sheet name", "#1674"), (140, "Cash", None), (143, "Cash", None)):
        wb["Su Dec "].append([no, day, name, None, None, 500, 69, 99, 30, None, None, None, order, None])
    wb.save(tmp_path / "b.xlsx")
    rep = wr.replace_all(db, read_workbook(tmp_path / "b.xlsx"), actor=system["admin"], file="b.xlsx")
    db.commit()

    assert rep["sheet_last_order"] == 1674
    assert {1007, 1008} <= set(db.scalars(select(Project.well_id)))
    assert {1007} == {k["number"] for k in rep["wells_kept"]} and {1008} == {k["number"] for k in rep["wells_from_shopify"]}
    assert db.scalar(select(Sacrifice).where(Sacrifice.sacrifice_no == 3100)).shopify_order == "#1701"
    q = {s.suqya_no: s for s in db.scalars(select(Suqya))}
    assert {n: q[n].donor_name for n in range(138, 143)} == {n: f"Shopify {n}" for n in range(138, 143)}
    assert q[141].cost == Decimal("69") and q[140].cost is None and q[143].donor_name == "Cash"
    assert {(k["number"], k["why"][0]) for k in rep["suqya"]["skipped"]} == {
        (138, "several orders in one cell"), (140, "number already used by another order")}


def test_order_numbers():
    from app.services.renumber import order_key, order_numbers
    assert order_numbers("#1640, #1641") == ["1640", "1641"] and order_key("#1640, #1641") == "1640"
    assert [order_key(v) for v in ("#1231", "1231 ", 1231, "", None, "cash")] == ["1231"] * 3 + [None] * 3


def test_upload_asks_before_changing_existing_numbers(system, client, db, tmp_path, monkeypatch):
    from app.models import Project
    from app.services import backup as bk
    from tests.conftest import login
    monkeypatch.setattr(bk, "backup_dir", lambda: tmp_path)
    admin = login(client, "admin@hayah.local")
    _book(tmp_path / "b.xlsx")

    def send(**data):
        return client.post("/api/admin/import-workbook/replace", headers=admin, data=data,
                           files={"file": ("b.xlsx", (tmp_path / "b.xlsx").read_bytes(), "application/octet-stream")})

    def number():
        db.expire_all()
        return db.scalar(select(Project.well_id).where(Project.shopify_order == "#1339"))
    assert len(send().json()["numbers"]["wells"]["moves"]) == 2
    r = send(apply="true", confirm="REPLACE")
    assert r.status_code == 409 and "1003→1004" in r.json()["detail"] and number() == 1003
    assert client.get("/api/admin/import-workbook/last", headers=admin).json() is None
    assert send(apply="true", confirm="REPLACE", allow_moves="true").status_code == 200 and number() == 1004
    last = client.get("/api/admin/import-workbook/last", headers=admin).json()
    assert {(m["kind"], m["from"], m["to"]) for m in last["moves"]} == {
        ("wells", 1003, 1004), ("wells", 1004, 1003), ("sacrifices", 3001, 2999)}


def test_move_onto_a_number_with_an_old_sheet_row_state(system, db, tmp_path):
    """Live 18 Dec 2026: a well moved onto a number whose Google Sheets row state was left from an older well
    (UniqueViolation on uq_sheet_row_state_tab_key). The stale state is dropped, the moved one is kept."""
    from app.models import Project, SheetRowState
    from app.services import workbook_replace as wr
    from app.services.workbook_xlsx import read_workbook
    db.add_all([SheetRowState(tab="Master Projects", row_key="1004", pushed_values={}, pushed_hash="old"),
                SheetRowState(tab="Master Projects", row_key="1003", pushed_values={}, pushed_hash="mine")])
    db.scalar(select(Project).where(Project.well_id == 1004)).well_id = 1010  # #1400: the sheet's 1004 is free
    db.commit()
    _book(tmp_path / "b.xlsx")
    rep = wr.replace_all(db, read_workbook(tmp_path / "b.xlsx"), actor=system["admin"], file="b.xlsx")
    db.flush()
    assert {(m["from"], m["to"]) for m in rep["numbers"]["wells"]["moves"]} == {(1003, 1004), (1010, 1003)}
    keys = {s.row_key: s.pushed_hash for s in db.scalars(select(SheetRowState))}
    assert keys.get("1004") == "mine" and "1010" not in keys
