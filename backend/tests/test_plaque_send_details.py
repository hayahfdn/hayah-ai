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
    assert "gender_state" not in pl["missing"] and not pl["anonymous"]  # a group of living and deceased (20 Dec 2026)
    assert pl["honoree_gender"] == "group" and pl["honoree_state"] == "mixed"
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
    assert s["main"] == "يدوي" and s["extras"] == "سيراميك" and s["country"] == "Pakistan"
    assert s["sale_price"] == "240.00" and s["shopify_order"] == "1444" and s["phone"] == "+44 7350 295849"
    assert "cost" not in s and "150" not in str(s)

    r = client.post("/api/sacrifices", headers=mgr, json={"sacrifice_no": 6301, "donor_name": "فاعل خير", "animal_type": "خروف",
                                                         "sale_price": "99", "shopify_order": "#1500"})
    assert r.status_code == 201, r.text
    s = client.get("/api/plaques/summary/sacrifice/6301", headers=staff).json()
    assert s["main"] == "خروف" and s["sale_price"] == "99.00" and s["shopify_order"] == "#1500"
    assert client.get("/api/plaques/sacrifices/6301", headers=staff).json()["sacrifice"]["shopify_order"] == "#1500"

    r = client.post("/api/suqya", headers=staff, json={"donor_name": "فاعل خير", "quantity": 200, "sale_price": 50})
    assert r.status_code == 201, r.text
    no = r.json()["suqya_no"]
    s = client.get(f"/api/plaques/summary/suqya/{no}", headers=staff).json()
    assert s["main"] == "200 عبوة" and s["sale_price"] == "50.00" and s["country"] is None  # no location: always Mecca
    assert client.get("/api/plaques/summary/well/999999", headers=staff).status_code == 404


def test_send_source_format():
    """Hayah (20 Dec 2026): the source is one of ten names and never says Shopify."""
    from app.services.sales_sources import send_source, unify
    cases = {
        "Shopify (Insta Ads · Gulf - Reels)": "Insta Ads", "Shopify (Insta Ads)": "Insta Ads", "Shopify (Instagram)": "Instagram",
        "insta ads": "Insta Ads", "ads/ig": "Insta Ads", "ads": "Insta Ads", "IG": "Instagram",
        "Shopify (Google)": "Google", "Shopify (Google Ads)": "Google Ads", "tiktok ads": "TikTok Ads", "Shopify (TikTok)": "TikTok",
        "Shopify (Snapchat)": "Snap", "snap ads": "Snap Ads", "fb": "Facebook", "Facebook Ads": "Facebook Ads",
        "Shopify": None, "": None, None: None, "customer referral": "Referral",
        "Hayahfoundation": None, "Shopify (hayahfoundation)": None, "Shopify (Hayah Foundation)": None,
        "https://www.hayahfoundation.com/": None, "Shopify (hayahfoundation.com)": None,
        "Shopify (Repeated/hayahfoundation)": "Repeated",
    }
    for raw, want in cases.items():
        assert send_source(raw) == want, (raw, send_source(raw))
    assert unify("Shopify (Google Ads)") == "Google"


def test_shopify_paid_sources():
    from app.services.shopify import sales_source
    assert sales_source({"attrs": {"utm_source": "google", "utm_medium": "cpc"}}) == "Shopify (Google Ads)"
    assert sales_source({"attrs": {}, "referrer": "https://www.google.com/", "landing": "/?gclid=abc"}) == "Shopify (Google Ads)"
    assert sales_source({"attrs": {"utm_source": "tiktok", "utm_medium": "paid"}}) == "Shopify (TikTok Ads)"
    assert sales_source({"attrs": {}, "referrer": "https://www.google.com/"}) == "Shopify (Google)"


def test_addons_one_word():
    """Hayah (20 Dec 2026): add-ons are one word, without the product title or the project's name."""
    from app.services.addons import short_item, shorten, sheep_count
    assert short_item("إضافة سيراميك للبئر (بئر الأمل)") == "سيراميك"
    assert short_item("Ceramic tiles (1633)") == "سيراميك"
    assert short_item("إطعام الفقراء مع الذبيحة") == "إطعام"
    assert short_item("Sheep add-on ×2") == "خروف ×2" and sheep_count(short_item("Sheep add-on ×2")) == 2
    assert short_item("لوحة إضافية") == "لوحة إضافية"
    assert shorten("خزان، إضافة سيراميك (مشروع 1633)") == "خزان, سيراميك"


def test_plaque_working_copy_kept_on_server(client, seeded, mocks):
    """Hayah (20 Dec 2026): the last change of a plaque is kept with the order until it is changed again."""
    mgr = login(client, "manager@hayah.local")
    r = client.post("/api/sacrifices", headers=mgr, json={"sacrifice_no": 6401, "donor_name": "أبو علي", "animal_type": "خروف"})
    assert r.status_code == 201, r.text
    assert client.get("/api/plaques/working/sacrifice/6401", headers=mgr).json() is None
    d = {"template": "sacrifice_portrait", "name": "أبو علي", "flag": "tz", "short_dua": "حفظه الله"}
    assert client.put("/api/plaques/working/sacrifice/6401", headers=mgr, json={"design": d}).status_code == 200
    d2 = {**d, "flag": "pk"}
    client.put("/api/plaques/working/sacrifice/6401", headers=mgr, json={"design": d2})
    w = client.get("/api/plaques/working/sacrifice/6401", headers=mgr).json()
    assert w["design"]["flag"] == "pk" and w["at"]
    assert client.delete("/api/plaques/working/sacrifice/6401", headers=mgr).status_code == 204
    assert client.get("/api/plaques/working/sacrifice/6401", headers=mgr).json() is None
    assert client.get("/api/plaques/working/sacrifice/999999", headers=mgr).status_code == 404


def test_returning_customer_source(client, seeded, mocks):
    """Hayah (20 Dec 2026): a customer who ordered before shows «Repeated/<source>»."""
    from app.services.sales_sources import send_source, unify
    assert send_source("Shopify (Repeated/Insta Ads · Gulf)") == "Repeated/Insta Ads"
    assert send_source("Shopify (Repeated/Website)") == "Repeated"
    assert send_source("Repeated") == "Repeated"
    assert unify("Shopify (Repeated/Insta Ads)") == "Referral"  # the "repeated" value of the default groups
    mgr = login(client, "manager@hayah.local")
    base = {"well_type": "يدوي", "country": "Pakistan", "sale_amount": "240", "customer_phone": "+447350295849"}
    assert client.post("/api/projects", headers=mgr, json={**base, "well_id": 7401, "order_date": "2026-11-01",
                                                          "shopify_order": "1500", "sales_source": "Instagram"}).status_code == 201
    assert client.post("/api/projects", headers=mgr, json={**base, "well_id": 7402, "order_date": "2026-12-01",
                                                          "shopify_order": "1600", "sales_source": "Shopify (Insta Ads)"}).status_code == 201
    r = client.post("/api/sacrifices", headers=mgr, json={"sacrifice_no": 7403, "donor_name": "x", "animal_type": "خروف",
                                                          "customer_phone": "+447350295849", "shopify_order": "1600"})
    assert r.status_code == 201, r.text
    assert client.get("/api/plaques/summary/well/7401", headers=mgr).json()["sales_source"] == "Instagram"  # the first order
    assert client.get("/api/plaques/summary/well/7402", headers=mgr).json()["sales_source"] == "Repeated/Insta Ads"
    # the sheep of order 1600 is part of the second order, which is itself a repeat; no source -> just Repeated
    assert client.get("/api/plaques/summary/sacrifice/7403", headers=mgr).json()["sales_source"] == "Repeated"


def test_well_details_name_source_and_sheep(client, seeded, mocks):
    """Hayah (21 Dec 2026): the $899 well is «كبير», an extra sheep is not listed with the well, and
    Shopify / Hayah's own site / nothing leave the source empty."""
    mgr = login(client, "manager@hayah.local")
    for no, extras, source, want in [(7501, "خزان, خروف", "Shopify", "خزان"), (7502, "خروف ×2", "Shopify (hayahfoundation)", None),
                                     (7503, "سيراميك", None, "سيراميك")]:
        r = client.post("/api/projects", headers=mgr, json={"well_id": no, "well_type": "عميق", "country": "Pakistan",
                                                           "sale_amount": "899", "extras": extras, "sales_source": source})
        assert r.status_code == 201, r.text
        s = client.get(f"/api/plaques/summary/well/{no}", headers=mgr).json()
        assert s["main"] == "كبير" and s["extras"] == want and s["sales_source"] is None, s
        assert client.get(f"/api/projects/{no}", headers=mgr).json()["well_type"] == "عميق"  # stored type unchanged
