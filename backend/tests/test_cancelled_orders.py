"""Cancelled and refunded Shopify orders (Hayah, 1 Jan 2027): the record keeps its number and is marked «ملغي»,
nothing else moves, the number is never used again, and it is not in the work lists or the totals."""
import pytest
from sqlalchemy import select

from app.models import Plaque, Project, Sacrifice, ShopifyOrder, Suqya
from tests.conftest import login
from tests.test_shopify import line, order, post_webhook, shop  # noqa: F401  (fixture)

WELL, SHEEP, WATER = "بئر سطحي بمضخة يدوية", "خروف", "سقيا الماء 100 عبوة"


def refunds(*amounts, status="success"):
    return [{"id": 1, "transactions": [{"kind": "refund", "status": status, "amount": str(a), "gateway": "x"}]} for a in amounts]


def well(oid, price=240, **kw):
    return order(oid=oid, name=f"#{oid}", lines=[line(oid * 10, WELL, price)], **kw)


def get(client, h, no):
    return client.get(f"/api/projects/{no}", headers=h).json()


def test_refund_minus_fee_marks_the_well_and_no_number_moves(client, shop):
    for n, oid in enumerate((2001, 2002, 2003)):
        post_webhook(client, well(oid), wid=f"a{n}")
    before = client.get("/api/finance/summary", headers=shop).json()["headline"]
    counted = client.get("/api/dashboard", headers=shop).json()["kpis"]["total_projects"]
    # like #1704: 97% given back, the item still on the order, Shopify says "partially refunded"
    post_webhook(client, well(2003, status="partially_refunded", refunds=refunds("232.74")), topic="orders/updated", wid="b")
    w = get(client, shop, 1402)
    assert (w["construction_status"], w["payment_status"], w["sale_amount"]) == ("cancelled", "refunded", "240.00")
    assert [get(client, shop, n)["shopify_order"] for n in (1400, 1401, 1402)] == ["#2001", "#2002", "#2003"]
    after = client.get("/api/finance/summary", headers=shop).json()["headline"]
    assert before["total_sales"] - after["total_sales"] == 240 and before["wells"] - after["wells"] == 1
    assert client.get("/api/dashboard", headers=shop).json()["kpis"]["total_projects"] == counted - 1
    row = client.get("/api/shopify/orders/list", headers=shop, params={"status": "cancelled"}).json()["orders"]
    assert [r["name"] for r in row] == ["#2003"] and row[0]["links"]["wells"][0]["no"] == 1402
    # it was the highest number: the next order still gets the one after it
    post_webhook(client, well(2004), wid="c")
    assert get(client, shop, 1403)["shopify_order"] == "#2004"
    # it stays in the wells list, with its mark
    rows = client.get("/api/projects", headers=shop, params={"page_size": 100}).json()["items"]
    assert {1400, 1401, 1402, 1403} <= {r["well_id"] for r in rows}


@pytest.mark.parametrize("change", [
    {"refunds": refunds("60")},                                   # a discount given back later
    {"refunds": refunds("240", status="failure")},                # a refund that did not go through
])
def test_small_or_failed_refund_changes_nothing(client, shop, change):
    post_webhook(client, well(2001), wid="a")
    post_webhook(client, well(2001, status="partially_refunded", **change), topic="orders/updated", wid="b")
    assert get(client, shop, 1400)["construction_status"] == "new_order"


def test_item_swapped_without_refund_keeps_its_well(client, shop):
    post_webhook(client, well(2001), wid="a")
    o = well(2001)
    o["line_items"][0]["current_quantity"] = 0
    o["line_items"].append({**line(999, "بئر ارتوازي متوسط", 499), "current_quantity": 1})
    post_webhook(client, o, topic="orders/updated", wid="b")
    assert get(client, shop, 1400)["construction_status"] == "new_order"


def test_one_item_refunded_marks_only_that_one(client, shop, db):
    lines = [line(1, WELL, 240), line(2, SHEEP, 160), line(3, WATER, 26, qty=2)]
    post_webhook(client, order(oid=2001, name="#2001", lines=lines), wid="a")
    sac = lambda: db.scalar(select(Sacrifice).where(Sacrifice.shopify_order == "#2001"))  # noqa: E731
    waters = lambda: [(s.suqya_no, s.cancelled) for s in db.scalars(select(Suqya).order_by(Suqya.suqya_no))]  # noqa: E731
    nos = [n for n, _ in waters()]
    gone = [{**lines[0], "current_quantity": 1}, {**lines[1], "current_quantity": 0}, {**lines[2], "current_quantity": 1}]
    o = order(oid=2001, name="#2001", lines=gone, status="partially_refunded", refunds=refunds("155.20", "25.22"))
    post_webhook(client, o, topic="orders/updated", wid="b")
    db.expire_all()
    assert sac().cancelled and waters() == [(nos[0], False), (nos[1], True)]
    assert get(client, shop, 1400)["construction_status"] == "new_order"
    assert not db.scalar(select(ShopifyOrder.cancelled).where(ShopifyOrder.name == "#2001"))
    # a manager takes the mark off: the next message from Shopify does not put it back
    h = shop
    assert client.patch(f"/api/sacrifices/{sac().sacrifice_no}", headers=h, json={"cancelled": False}).json()["cancelled"] is False
    assert client.patch(f"/api/suqya/{nos[1]}", headers=h, json={"cancelled": False}).json()["cancelled"] is False
    post_webhook(client, {**o, "note": "x"}, topic="orders/updated", wid="c")
    db.expire_all()
    assert not sac().cancelled and waters()[1] == (nos[1], False)


def test_built_well_is_not_marked(client, shop):
    post_webhook(client, well(2001), wid="a")
    client.patch("/api/projects/1400", headers=shop, json={"construction_status": "completed"})
    post_webhook(client, well(2001, status="refunded", refunds=refunds("240")), topic="orders/updated", wid="b")
    w = get(client, shop, 1400)
    assert w["construction_status"] == "completed" and w["payment_status"] == "refunded" and "already built" in w["notes"]


def test_order_refunded_before_it_arrives_makes_nothing(client, shop, db):
    post_webhook(client, well(2001, status="partially_refunded", refunds=refunds("232.74")), wid="a")
    assert db.scalar(select(Project).where(Project.shopify_order == "#2001")) is None
    assert client.get("/api/shopify/orders/list", headers=shop).json()["orders"][0]["cancelled"] is True


def test_cancelled_leaves_plaques_and_contractor_view(client, shop, db):
    post_webhook(client, order(oid=2001, name="#2001", lines=[line(1, WELL, 240), line(2, SHEEP, 160)]), wid="a")
    assert len(db.scalars(select(Plaque)).all()) >= 2
    n = client.get("/api/ops/counts", headers=shop).json()["plaques"]["needs_confirmation"]
    cid = client.get("/api/contractors", headers=shop).json()
    p1 = login(client, "p1@hayah.local")
    mine = client.get("/api/projects", headers=p1).json()["items"][0]["contractor_id"]
    assert cid and client.patch("/api/projects/1400", headers=shop, json={"contractor_id": mine}).status_code == 200
    seen = lambda: 1400 in {r["well_id"] for r in client.get("/api/projects", headers=p1).json()["items"]}  # noqa: E731
    assert seen()
    post_webhook(client, order(oid=2001, name="#2001", lines=[line(1, WELL, 240), line(2, SHEEP, 160)], status="refunded",
                               cancelled="2026-11-19T10:00:00+02:00"), topic="orders/cancelled", wid="b")
    assert not seen()
    assert client.get("/api/ops/counts", headers=shop).json()["plaques"]["needs_confirmation"] == n - 2


def test_first_sync_finds_earlier_refunds_once(client, shop, db, monkeypatch):
    from app.services import shopify as svc
    post_webhook(client, well(2001), wid="a")
    asked = []

    def node():
        money = lambda v: {"shopMoney": {"amount": v, "currencyCode": "USD"}}  # noqa: E731
        return {"id": "gid://shopify/Order/2001", "name": "#2001", "createdAt": "2026-11-18T08:08:45Z",
                "displayFinancialStatus": "PARTIALLY_REFUNDED", "cancelledAt": None, "note": None, "customAttributes": [],
                "currentTotalPriceSet": money("0.0"), "totalRefundedSet": money("232.74"),
                "lineItems": {"nodes": [{"id": "gid://shopify/LineItem/20010", "title": WELL, "variantTitle": None, "quantity": 1,
                                         "currentQuantity": 0, "customAttributes": [], "originalUnitPriceSet": money("240.0"),
                                         "discountAllocations": []}]}}

    def page(_db, _query, variables):
        refunds_only = "partially_refunded" in (variables["q"] or "")
        asked.append(refunds_only)
        return {"pageInfo": {"hasNextPage": False, "endCursor": None}, "nodes": [node()] if refunds_only else []}

    monkeypatch.setattr(svc, "orders_page", page)
    assert svc.sync_now(db)["cancelled"] == ["#2001"]
    assert get(client, shop, 1400)["construction_status"] == "cancelled"
    assert "cancelled" not in svc.sync_now(db) and asked.count(True) == 1
