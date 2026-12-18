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
    assert set(wells) == {1003, 1004}                      # #1445 is older than the sheet's last order and not in it: deleted (sheet only, 18 Dec 2026)
    assert rep["wells_deleted"] == [1005]                  # (first moved right after the sheet's highest number)
    moves = {(m["from"], m["to"]) for m in rep["numbers"]["wells"]["moves"]}
    assert moves == {(1003, 1004), (1004, 1003), (1007, 1005)}

    sac = db.scalar(select(Sacrifice).where(Sacrifice.sacrifice_no == 2999))
    assert sac.donor_name == "Sheep of #1339" and sac.customer_phone == "971501234567" and sac.intention == "صدقة"
    assert renumber.next_sacrifice_no(db) == 3000

    q = {s.suqya_no: s for s in db.scalars(select(Suqya))}
    assert set(q) == {126, 127, 128}
    assert [q[127].id, q[128].id] == system["suqya_ids"]     # the two Shopify سقيا of #1454 keep their records
    assert q[127].design["suqya_no"] == "127"
    assert (q[127].donor_name, q[127].dua, q[127].quantity) == ("متبرع ثاني", "حفظه الله", 500)
    assert q[127].delivery_date == date(2026, 12, 9) and q[127].cost == Decimal("69")
    assert q[126].shopify_order == "#1451"
    assert qsvc.next_no(db) == 129
    assert rep["suqya"]["added"] == [126] and sorted(rep["suqya"]["updated"]) == [127, 128]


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
    assert rep["suqya"] == {"added": [], "updated": [], "deleted": [], "kept": []}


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



def test_sheet_only_deletes_shopify_orders_not_in_the_sheet(system, db, tmp_path):
    """Hayah, 18 Dec 2026: only the sheet's orders stay. A Shopify order not in the sheet is deleted from the
    system (with its automatic plaque draft); the Shopify order itself stays on the Shopify orders page.
    One with a real plaque is kept and listed."""
    from app.models import Plaque, PlaqueStatus, Project, ShopifyOrder, ShopifyOrderItem
    from app.services import projects as psvc, workbook_replace as wr
    from app.services.workbook_xlsx import read_workbook
    p = psvc.get_by_well_id(db, 1007)
    assert db.scalar(select(Plaque).where(Plaque.project_id == p.id)) is not None   # the automatic draft
    o = ShopifyOrder(shopify_id=1450, name="#1450", raw={})
    db.add(o)
    db.flush()
    db.add(ShopifyOrderItem(order_id=o.id, line_item_id=1, unit=1, kind="well", project_id=p.id))
    worked = psvc.create_project(db, {"well_id": 1008, "customer_name": "Plaque approved", "shopify_order": "#1452"},
                                 actor=None, source="shopify")
    db.scalar(select(Plaque).where(Plaque.project_id == worked.id)).status = PlaqueStatus.customer_approved
    db.commit()

    _book(tmp_path / "b.xlsx")
    rep = wr.replace_all(db, read_workbook(tmp_path / "b.xlsx"), actor=system["admin"], file="b.xlsx")
    wr.finish(db, rep, actor=system["admin"], backup={"files": []})
    db.commit()
    left = {x.well_id: x for x in db.scalars(select(Project).where(Project.is_sample.is_(False)))}
    assert left[1006].shopify_order == "#1452"            # kept for its plaque (moved after the sheet's top)
    assert set(left) == {1003, 1004, 1006} and rep["wells_deleted"] == [1005]
    assert rep["wells_kept"] == [{"number": 1006, "why": ["plaque"]}]
    assert db.get(ShopifyOrder, o.id) is not None
    assert db.scalar(select(ShopifyOrderItem.project_id).where(ShopifyOrderItem.order_id == o.id)) is None


def test_shopify_orders_after_the_sheets_last_order_are_kept(system, db, tmp_path):
    """Hayah, 18 Dec 2026: "only take from the sheet orders till #1639, complete the rest from shopify from #1640".
    The test sheet's last Shopify order is #1454: a newer Shopify well, sacrifice and سقيا stay; an older one
    that is not in the sheet still goes."""
    from app.models import Project, Sacrifice, Suqya
    from app.services import finance as fin, projects as psvc, workbook_replace as wr
    from app.services.workbook_xlsx import read_workbook
    psvc.create_project(db, {"well_id": 1008, "customer_name": "New from Shopify", "shopify_order": "#1460"},
                        actor=None, source="shopify")
    psvc.create_project(db, {"well_id": 1009, "customer_name": "Old, not in the sheet", "shopify_order": "#1440"},
                        actor=None, source="shopify")
    db.add(Sacrifice(sacrifice_no=3100, donor_name="New sheep", shopify_order="#1461"))
    db.add(Suqya(suqya_no=140, donor_name="New water", shopify_order="#1462"))
    db.add(Suqya(suqya_no=141, donor_name="Old water", shopify_order="#1300"))
    db.commit()

    _book(tmp_path / "b.xlsx")
    rep = wr.replace_all(db, read_workbook(tmp_path / "b.xlsx"), actor=system["admin"], file="b.xlsx")
    db.commit()
    assert rep["sheet_last_order"] == 1454
    wells = {x.shopify_order: x for x in db.scalars(select(Project).where(Project.is_sample.is_(False)))}
    assert "#1460" in wells and "#1440" not in wells
    assert [k["why"] for k in rep["wells_from_shopify"]] == [["Shopify order #1460, after the sheet's last order #1454"]]
    assert db.scalar(select(Sacrifice).where(Sacrifice.shopify_order == "#1461")) is not None
    assert len(rep["sacrifices_from_shopify"]) == 1
    left = {q.shopify_order for q in db.scalars(select(Suqya))}
    assert "#1462" in left and "#1300" not in left
    assert len(rep["suqya"]["from_shopify"]) == 1


def test_newer_shopify_wells_start_at_the_first_well_id_setting(system, db, tmp_path):
    """Hayah, 18 Dec 2026: "add the next well from shopify as number 1630 and continue from there". With the
    Shopify setting First Well ID = 1010, the Shopify wells after the sheet become 1010, 1011 in order number
    order, and the next Shopify well continues after them."""
    from app.models import Project
    from app.services import projects as psvc, shopify, workbook_replace as wr
    from app.services.workbook_xlsx import read_workbook
    psvc.create_project(db, {"well_id": 1009, "customer_name": "Second", "shopify_order": "#1471"}, actor=None, source="shopify")
    psvc.create_project(db, {"well_id": 1008, "customer_name": "First", "shopify_order": "#1470"}, actor=None, source="shopify")
    psvc.create_project(db, {"well_id": 1005, "customer_name": "Old, not in the sheet", "shopify_order": "#1440"},
                        actor=None, source="shopify")
    shopify.save_config(db, {"well_id_start": 1010}, None)
    db.commit()
    _book(tmp_path / "b.xlsx")
    rep = wr.replace_all(db, read_workbook(tmp_path / "b.xlsx"), actor=system["admin"], file="b.xlsx")
    db.commit()
    wells = {x.shopify_order: x.well_id for x in db.scalars(select(Project).where(Project.is_sample.is_(False)))}
    assert wells["#1470"] == 1010 and wells["#1471"] == 1011 and "#1440" not in wells
    assert shopify._next_well_id(db, shopify.config(db)) == 1012


def test_move_onto_a_number_with_an_old_sheet_row_state(system, db, tmp_path):
    """Live 18 Dec 2026: a well moved onto a number whose Google Sheets row state was left from an older well
    (UniqueViolation on uq_sheet_row_state_tab_key). The stale state is dropped, the moved one is kept."""
    from app.models import SheetRowState
    from app.services import workbook_replace as wr
    from app.services.workbook_xlsx import read_workbook
    db.add_all([SheetRowState(tab="Master Projects", row_key="1005", pushed_values={}, pushed_hash="old"),
                SheetRowState(tab="Master Projects", row_key="1007", pushed_values={}, pushed_hash="mine")])
    db.commit()
    _book(tmp_path / "b.xlsx")
    rep = wr.replace_all(db, read_workbook(tmp_path / "b.xlsx"), actor=system["admin"], file="b.xlsx")
    db.flush()
    assert {(m["from"], m["to"]) for m in rep["numbers"]["wells"]["moves"]} >= {(1007, 1005)}
    keys = {s.row_key: s.pushed_hash for s in db.scalars(select(SheetRowState))}
    assert keys.get("1005") == "mine" and "1007" not in keys
