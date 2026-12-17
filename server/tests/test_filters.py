from app.config import _merge
from app.filters import TextFilter

BLOCK = ["terima kasih", "terima kasih telah menonton", "subtitle by*", "*amara.org*"]


def tf():
    return TextFilter(BLOCK, {"gw": "gue"})


def test_blocklist_whole_line():
    f = tf()
    assert f.is_hallucination("Terima kasih.")
    assert f.is_hallucination("Terima kasih telah menonton!")
    assert f.is_hallucination("Subtitle by Rizky")
    assert f.is_hallucination("Subtitles by the Amara.org community")
    assert f.is_hallucination("   ")


def test_real_sentence_survives():
    f = tf()
    assert not f.is_hallucination("Terima kasih buat donasinya, bang!")
    assert not f.is_hallucination("Halo semuanya, selamat datang")


def test_collapse_repeats():
    assert TextFilter.collapse_repeats("ya ya ya ya ya oke") == "ya ya oke"
    assert TextFilter.collapse_repeats("ayo main ayo main ayo main lagi") == "ayo main ayo main lagi"
    assert TextFilter.collapse_repeats("satu dua tiga") == "satu dua tiga"


def test_apply_replacement_and_capitalize():
    assert tf().apply("gw mau main") == "Gue mau main"


def test_config_merge_replaces_replacements_map():
    base = {"filters": {"blocklist": ["a"], "replacements": {"gw": "gue"}}}
    merged = _merge(base, {"filters": {"replacements": {}}})
    assert merged["filters"]["replacements"] == {}
    assert merged["filters"]["blocklist"] == ["a"]
