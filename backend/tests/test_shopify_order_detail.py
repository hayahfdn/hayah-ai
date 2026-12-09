"""«تفاصيل طلب شوبيفاي» (Hayah, 28 Nov 2026): one page with everything that came from Shopify for an order,
phone numbers repaired automatically (wrong / doubled country code, extra 0) and a WhatsApp link."""
from app.services.phones import normalize
from tests.conftest import login
from tests.test_shopify import line, order, post_webhook, shop  # noqa: F401  (fixture)


def test_phone_repairs():
    cases = {
        "+966966501234567": ("+966501234567", "double_cc"),
        "+962 00962 791234567": ("+962791234567", "double_cc"),
        "+44962791234567": ("+962791234567", "wrong_cc"),
        "+1 +44 7911 123456": ("+447911123456", "wrong_cc"),
        "+9660501234567": ("+966501234567", "extra_zero"),
        "00966 0501234567": ("+966501234567", "extra_zero"),
        "+44 07911 123456": ("+447911123456", "extra_zero"),
    }
    for raw, (e164, fix) in cases.items():
        r = normalize(raw)
        assert r["status"] == "valid" and r["e164"] == e164 and fix in r["fixes"], (raw, r)
    assert normalize("+447911123456")["fixes"] == []
    # a local number after a wrong code is never guessed
    assert normalize("+44 0791234567")["status"] == "invalid"
    assert normalize("07911123456")["status"] == "needs_country"


def test_order_detail_page(client, shop):
    o = order(oid=9101, name="#4101", note="رجاءً التواصل مساءً", total_price="1087",
              phone="+44962791234567", billing_address={"name": "Test Donor", "country_code": "GB", "address1": "1 Secret St"},
              email="secret@example.com",
              note_attributes=[{"name": "utm_source", "value": "ig"}, {"name": "_hidden", "value": "x"}],
              lines=[line(21, "بئر ارتوازي عميق", 899, props={"الإهداء": "عن أمي", "رقم الهاتف (WhatsApp)": "+966966501234567",
                                                               "الدولة المطلوبة": "باكستان", "_internal": "x"}),
                     line(22, "خزان مياه إضافي", 89, props={"للمشروع": "بئر ارتوازي عميق"})])
    assert post_webhook(client, o, wid="d1").status_code == 200
    staff = login(client, "staff@hayah.local")
    row = client.get("/api/shopify/orders/list", headers=staff).json()["orders"][0]
    assert row["phone_e164"] == "+966501234567"  # the WhatsApp box on the item, repaired
    d = client.get(f"/api/shopify/orders/{row['id']}", headers=staff)
    assert d.status_code == 200, d.text
    d = d.json()
    assert d["name"] == "#4101" and d["note"] == "رجاءً التواصل مساءً" and d["country_code"] == "GB"
    ph = d["phones"]
    assert [p["e164"] for p in ph] == ["+966501234567", "+962791234567"]
    assert "double_cc" in ph[0]["fixes"] and ph[0]["where"] == "item" and "wrong_cc" in ph[1]["fixes"]
    first = d["items"][0]
    assert first["props"]["الإهداء"] == "عن أمي" and first["props"]["رقم الهاتف (WhatsApp)"] == "+966966501234567"
    assert "_internal" not in first["props"] and d["attrs"] == {"utm_source": "ig"}
    assert d["subtotal"] == 988.0 and d["total"] == 1087.0
    assert any(m["well"] for m in d["made"])
    text = str(d)
    assert "Secret St" not in text and "secret@example.com" not in text  # never stored
    assert "cost" not in text and "profit" not in text


def test_order_detail_roles(client, shop):
    post_webhook(client, order(oid=9102, name="#4102"), wid="d2")
    staff = login(client, "staff@hayah.local")
    oid = client.get("/api/shopify/orders/list", headers=staff).json()["orders"][0]["id"]
    assert client.get(f"/api/shopify/orders/{oid}").status_code == 401
    assert client.get("/api/shopify/orders/999999", headers=staff).status_code == 404
    assert client.get(f"/api/shopify/orders/{oid}", headers=login(client, "p1@hayah.local")).status_code == 403


def test_order_by_number(client, shop):
    post_webhook(client, order(oid=9103, name="#4103"), wid="d3")
    staff = login(client, "staff@hayah.local")
    oid = client.get("/api/shopify/orders/list", headers=staff).json()["orders"][0]["id"]
    for n in ("4103", "%234103"):  # the page sends the digits; an encoded # also works
        r = client.get(f"/api/shopify/orders/by-number/{n}", headers=staff)
        assert r.status_code == 200 and r.json()["id"] == oid, n
    assert client.get("/api/shopify/orders/by-number/9999", headers=staff).status_code == 404
    assert client.get("/api/shopify/orders/by-number/4103", headers=login(client, "p1@hayah.local")).status_code == 403
