"""Hayah (19 Dec 2026): the seven prayers (the neutral one confirms the plaque like فاعل خير), the WhatsApp
details of an order (selling price only, never cost) and the Shopify number on sacrifice plaques."""
from tests.conftest import login
from tests.test_plaque_flow import _new_well, _save


def test_neutral_prayer_picked_by_an_employee_needs_no_gender(client, seeded, mocks):
    staff = login(client, "staff@hayah.local")
    pl = _new_well(client, staff, 7301, customer_name="سامر")
    assert "gender_state" in pl["missing"]
    assert _save(client, staff, 7301, {"name": "سامر", "dua_kind": "neutral", "dua_sure": True}).status_code == 201
    pl = client.get(f"/api/plaques/{pl['id']}", headers=staff).json()
    assert "gender_state" not in pl["missing"] and pl["anonymous"]
    # the neutral prayer chosen automatically (not sure) still asks an employee to confirm
    pl2 = _new_well(client, staff, 7302, customer_name="سامر")
    assert _save(client, staff, 7302, {"name": "سامر", "dua_kind": "neutral", "dua_sure": False}).status_code == 201
    assert "gender_state" in client.get(f"/api/plaques/{pl2['id']}", headers=staff).json()["missing"]


def test_anonymous_name_saved_with_neutral_prayer(client, seeded, mocks):
    staff = login(client, "staff@hayah.local")
    pl = _new_well(client, staff, 7303, customer_name="فاعل خير")
    assert _save(client, staff, 7303, {"name": "فاعل خير", "dua_kind": "neutral", "short_dua": "#1444"}).status_code == 201
    assert client.get(f"/api/plaques/{pl['id']}", headers=staff).json()["anonymous"]


def test_summary_for_wells_sacrifices_and_suqya(client, seeded, mocks):
    mgr, staff = login(client, "manager@hayah.local"), login(client, "staff@hayah.local")
    r = client.post("/api/projects", headers=mgr, json={"well_id": 7310, "well_type": "يدوي", "country": "Pakistan", "sale_amount": "240",
                                                       "cost": "150", "extras": "سيراميك", "sales_source": "Instagram",
                                                       "shopify_order": "1444", "customer_phone": "+447350295849"})
    assert r.status_code == 201, r.text
    s = client.get("/api/plaques/summary/well/7310", headers=staff).json()
    assert s["main"] == "بئر بمضخة يدوية" and s["extras"] == "سيراميك" and s["country"] == "Pakistan"
    assert s["sale_price"] == "240.00" and s["shopify_order"] == "1444" and s["phone"] == "+447350295849"
    assert "cost" not in s and "150" not in str(s)

    r = client.post("/api/sacrifices", headers=mgr, json={"sacrifice_no": 6301, "donor_name": "فاعل خير", "animal_type": "خروف",
                                                         "sale_price": "99", "shopify_order": "#1500"})
    assert r.status_code == 201, r.text
    s = client.get("/api/plaques/summary/sacrifice/6301", headers=staff).json()
    assert s["main"] == "ذبيحة صدقة (خروف)" and s["sale_price"] == "99.00" and s["shopify_order"] == "#1500"
    assert client.get("/api/plaques/sacrifices/6301", headers=staff).json()["sacrifice"]["shopify_order"] == "#1500"

    r = client.post("/api/suqya", headers=staff, json={"donor_name": "فاعل خير", "quantity": 200, "sale_price": 50})
    assert r.status_code == 201, r.text
    no = r.json()["suqya_no"]
    s = client.get(f"/api/plaques/summary/suqya/{no}", headers=staff).json()
    assert s["main"] == "سقيا ماء في الحرم · 200 عبوة" and s["sale_price"] == "50.00"
    assert client.get("/api/plaques/summary/well/999999", headers=staff).status_code == 404
