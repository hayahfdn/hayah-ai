"""Orders an upload deleted come back with their data and numbers (Hayah, 24 Dec 2026)."""
from sqlalchemy import delete, select

from tests.conftest import login
from tests.test_shopify import line, order, post_webhook, run_jobs, shop  # noqa: F401


def _send(client, n, lines):
    post_webhook(client, order(oid=n, name=f"#{n}", lines=lines), wid=f"w{n}")
    run_jobs()


def _numbers(db):
    from app.models import Project, Sacrifice, Suqya
    db.expire_all()
    return ({p.shopify_order: p.well_id for p in db.scalars(select(Project).where(Project.is_sample.is_(False)))},
            {s.shopify_order: s.sacrifice_no for s in db.scalars(select(Sacrifice).where(Sacrifice.is_sample.is_(False)))},
            sorted((q.suqya_no, q.shopify_order) for q in db.scalars(select(Suqya))))


def test_deleted_orders_come_back_in_shopify_order(client, shop, db, tmp_path, monkeypatch):  # noqa: F811
    from app.models import Plaque, PlaqueVersion, Project, ProjectEvent, Sacrifice, ShopifyOrderItem, Suqya
    from app.services import backup as bk, projects as psvc
    from app.services.audit import audit, snapshot
    monkeypatch.setattr(bk, "backup_dir", lambda: tmp_path)
    well = lambda n: line(n * 10, "بئر سطحي بمضخة يدوية", 240)  # noqa: E731
    _send(client, 1640, [line(16400, "خدمة سقيا الماء لضيوف الرحمن في مكة", 29, qty=3, variant="100 عبوة")])
    _send(client, 1723, [well(1723)])
    _send(client, 1724, [line(17240, "خروف", 160)])
    _send(client, 1725, [well(1725)])
    _send(client, 1726, [well(1726), line(17261, "خروف", 99, props={"للمشروع": "بئر سطحي بمضخة يدوية"})])
    before = _numbers(db)
    assert [before[0][f"#{n}"] for n in (1723, 1725, 1726)] == [1400, 1401, 1402]
    psvc.update_project(db, psvc.get_by_well_id(db, 1401), {"village": "Mithi"}, actor=None)
    db.commit()

    # what the upload of 24 Dec did: the newer orders deleted (copy in the audit log), سقيا of one order merged
    wells = [psvc.get_by_well_id(db, n) for n in (1401, 1402)]
    sacs = list(db.scalars(select(Sacrifice).where(Sacrifice.is_sample.is_(False))))
    audit(db, "workbook.replace_deleted", "workbook", "x.xlsx", before={"wells": [snapshot(p) for p in wells], "sacrifices": [snapshot(s) for s in sacs]})
    water = list(db.scalars(select(Suqya).order_by(Suqya.suqya_no)))
    for i in db.scalars(select(ShopifyOrderItem)):
        if i.project_id in [p.id for p in wells]:
            i.project_id = None
        i.sacrifice_id = None
        i.suqya_id = None
    db.flush()
    pl = select(Plaque.id).where((Plaque.project_id.in_([p.id for p in wells])) | (Plaque.sacrifice_id.in_([s.id for s in sacs])))
    ids = list(db.scalars(pl))
    db.execute(Plaque.__table__.update().where(Plaque.id.in_(ids)).values(current_version_id=None, approved_version_id=None))
    db.execute(delete(PlaqueVersion).where(PlaqueVersion.plaque_id.in_(ids)))
    db.execute(delete(Plaque).where(Plaque.id.in_(ids)))
    db.execute(delete(ProjectEvent).where(ProjectEvent.project_id.in_([p.id for p in wells])))
    db.execute(delete(Sacrifice).where(Sacrifice.id.in_([s.id for s in sacs])))
    db.execute(delete(Project).where(Project.id.in_([p.id for p in wells])))
    db.execute(delete(Suqya).where(Suqya.id.in_([w.id for w in water])))
    db.add(Suqya(suqya_no=1, donor_name="Two orders in one row", shopify_order="#1640, #1641"))
    db.commit()
    _send(client, 1752, [well(1752)])                       # a new order takes a deleted one's number
    assert _numbers(db)[0]["#1752"] == 1401

    staff = login(client, "staff@hayah.local")
    url = "/api/admin/import-workbook"
    assert client.post(f"{url}/restore", headers=staff).status_code == 403
    assert client.get(f"{url}/missing", headers=shop).json() == {"missing": 7, "suqya": 0}
    lost = _numbers(db)
    pv = client.post(f"{url}/restore", headers=shop).json()
    assert not pv["applied"] and len(pv["restored"]) == 7 and pv["failed"] == [] and _numbers(db) == lost   # preview saves nothing
    r = client.post(f"{url}/restore", headers=shop, data={"apply": "true"}).json()
    assert r["applied"] and [(m["from"], m["to"], m["order"]) for m in r["moved"]] == [(1401, 1403, "#1752"), (1, 4, "#1640, #1641")]
    assert [(d["number"], d["order"]) for d in r["duplicates"]] == [(4, "#1640, #1641")]   # kept and listed, never deleted

    after = _numbers(db)
    assert after[0] == {**before[0], "#1752": 1403} and after[1] == before[1]
    assert after[2] == before[2] + [(4, "#1640, #1641")]
    back = psvc.get_by_well_id(db, 1401)
    assert back.village == "Mithi" and back.customer_name == "Test Donor"     # with what was typed in the system
    sheep = db.scalar(select(Sacrifice).where(Sacrifice.shopify_order == "#1726"))
    assert sheep.parent_project_id == psvc.get_by_well_id(db, 1402).id
    assert client.get(f"{url}/missing", headers=shop).json() == {"missing": 0, "suqya": 0}
    _send(client, 1756, [well(1756)])
    assert _numbers(db)[0]["#1756"] == 1404


WATER = "خدمة سقيا الماء لضيوف الرحمن في مكة"


def _water(client, n, price=29, boxes="100 عبوة", qty=1):
    _send(client, n, [line(n * 10, WATER, price, qty=qty, variant=boxes)])


def _suqya(db):
    return _numbers(db)[2]


def test_old_suqya_made_twice_goes_back_in_place(client, shop, db, tmp_path, monkeypatch):  # noqa: F811
    """Hayah's photo, 24 Dec 2026: #1319 (113) stood again at 149, and #1640 started after it instead of after 137."""
    from decimal import Decimal

    from app.models import ShopifyOrderItem, Suqya
    from app.services import backup as bk, shopify as svc
    monkeypatch.setattr(bk, "backup_dir", lambda: tmp_path)
    url = "/api/admin/import-workbook"
    _water(client, 1319, 1330, "5000 عبوة")
    _water(client, 1581)
    copy = Suqya(suqya_no=14, donor_name="copy", shopify_order="#1319", quantity=5000, sale_price=1330, cost=Decimal(660))
    db.add(copy)
    db.flush()
    item = db.scalar(select(ShopifyOrderItem).where(ShopifyOrderItem.line_item_id == 13190))
    item.suqya_id = copy.id                                  # the sync's second record holds the link
    db.commit()
    _water(client, 1640, qty=2)
    _water(client, 1641)
    db.add(Suqya(suqya_no=18, donor_name="two", shopify_order="#1640, #1641"))
    db.commit()
    assert [n for n, _ in _suqya(db)] == [1, 2, 14, 15, 16, 17, 18]

    assert client.get(f"{url}/missing", headers=shop).json() == {"missing": 0, "suqya": 1}
    lost = _suqya(db)
    pv = client.post(f"{url}/restore", headers=shop).json()
    assert _suqya(db) == lost and pv["deleted"] == []
    assert [(m["from"], m["to"]) for m in pv["moved"]] == [(14, 6), (15, 3), (16, 4), (17, 5), (18, 7)]
    assert [(d["number"], d["same_as"]) for d in pv["duplicates"]] == [(6, 1), (7, None)]

    # without a tick nothing is deleted
    client.post(f"{url}/restore", headers=shop, data={"apply": "true"})
    fixed = [(1, "#1319"), (2, "#1581"), (3, "#1640"), (4, "#1640"), (5, "#1641")]
    assert _suqya(db) == fixed + [(6, "#1319"), (7, "#1640, #1641")]
    # ticked: the copy goes, its cost stays on the original, and the sync does not make it again
    ids = [d["id"] for d in pv["duplicates"]]
    r = client.post(f"{url}/restore", headers=shop, data={"apply": "true", "delete_ids": ids}).json()
    assert len(r["deleted"]) == 2 and r["duplicates"] == [] and _suqya(db) == fixed
    assert db.scalar(select(Suqya.cost).where(Suqya.suqya_no == 1)) == 660
    assert svc.import_missing_suqya(db) == []
    assert client.get(f"{url}/missing", headers=shop).json() == {"missing": 0, "suqya": 0}
    _water(client, 1650)
    assert _suqya(db)[-1] == (6, "#1650")


def test_old_suqya_with_a_free_place_returns_to_it(client, shop, db, tmp_path, monkeypatch):  # noqa: F811
    from app.models import Suqya
    from app.services import backup as bk
    monkeypatch.setattr(bk, "backup_dir", lambda: tmp_path)
    for n in (1299, 1319, 1581, 1640):
        _water(client, n)
    db.scalar(select(Suqya).where(Suqya.shopify_order == "#1640")).suqya_no = 10
    db.scalar(select(Suqya).where(Suqya.shopify_order == "#1319")).suqya_no = 9
    db.commit()
    client.post("/api/admin/import-workbook/restore", headers=shop, data={"apply": "true"})
    assert _suqya(db) == [(1, "#1299"), (2, "#1319"), (3, "#1581"), (4, "#1640")]


def test_sync_links_a_workbook_suqya_instead_of_a_second_one(client, shop, db):  # noqa: F811
    from app.models import ShopifyOrderItem, Suqya
    from app.services import shopify as svc
    _water(client, 1319, 1330, "5000 عبوة")
    db.scalar(select(ShopifyOrderItem).where(ShopifyOrderItem.line_item_id == 13190)).suqya_id = None
    db.commit()
    assert svc.import_missing_suqya(db) == ["#1319: سقيا 1"]
    db.commit()
    assert _suqya(db) == [(1, "#1319")] and svc.import_missing_suqya(db) == []
    assert db.scalar(select(Suqya.id)) == db.scalar(select(ShopifyOrderItem.suqya_id))
