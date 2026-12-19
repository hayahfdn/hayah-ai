"""Hayah (2026-12-17): new display names for the four well types; stored keys stay the same."""
from app.services import shopify as sh
from app.services import well_types as wt


def test_labels():
    assert wt.label("يدوي") == "بئر بمضخة يدوية"
    assert wt.label("متوسط") == "بئر كهربائي متوسط"
    assert wt.label("عميق") == "بئر كهربائي كبير"
    assert wt.label("شمسي") == "بئر بالطاقة الشمسية"
    assert wt.label("شيء آخر") == "شيء آخر"


def test_new_names_fold_into_the_same_keys():
    for key, name in wt.LABELS.items():
        if key != wt.LEGACY:
            assert wt.normalize(name) == key
    # the old electric well and older names still work
    assert wt.normalize("كهربائي") == wt.LEGACY
    assert wt.normalize("بئر ارتوازي عميق") == "عميق"
    assert wt.normalize("بئر سطحي بمضخة يدوية") == "يدوي"


def test_shopify_titles_with_new_names():
    assert sh.well_type("بئر كهربائي كبير") == "عميق"
    assert sh.well_type("بئر كهربائي متوسط") == "متوسط"
    assert sh.well_type("بئر بمضخة يدوية") == "يدوي"
    assert sh.well_type("بئر بالطاقة الشمسية") == "شمسي"
