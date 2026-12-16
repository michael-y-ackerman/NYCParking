import copy

from nycparking import publish, schema


def _build() -> dict:
    return {
        "years": [2026],
        "curbs": dict.fromkeys(publish.MAP_FILES, 183_000),
        "boroughs": {
            b: {"curbs": 30_000, "confident": 0.2, "mean_risk": 0.03} for b in publish.BOROUGHS
        },
    }


def test_a_normal_build_passes():
    assert publish.problems(_build(), None) == []
    assert publish.problems(_build(), _build()) == []


def test_a_small_area_never_replaces_the_city():
    new = _build()
    new["curbs"]["risk"] = 1_160
    assert any("1,160" in p for p in publish.problems(new, None))


def test_a_missing_or_empty_borough_fails():
    new = _build()
    del new["boroughs"]["4"]
    new["boroughs"]["5"]["confident"] = 0.0
    found = publish.problems(new, None)
    assert any("borough 4" in p for p in found)
    assert any("borough 5" in p for p in found)


def test_a_jump_against_the_live_build_fails():
    for key, value in (("mean_risk", 0.06), ("mean_risk", 0.01), ("confident", 0.1)):
        new = copy.deepcopy(_build())
        new["boroughs"]["3"][key] = value
        assert publish.problems(new, None) == []
        assert len(publish.problems(new, _build())) == 1


def test_summarize():
    def curb(bf_id, conf, p):
        h = schema.pack_hourly([p] * schema.HOURS_PER_WEEK)
        return {"properties": {"id": bf_id, "conf": conf, "h": h}}

    risk = {"features": [curb("a", 0, 0.0), curb("b", 2, 0.0), curb("c", 1, 0.0)]}
    s = publish.summarize(risk, {"a": 1, "b": 1, "c": 3}, {"risk": 3}, [2026])
    assert s["boroughs"]["1"] == {"curbs": 2, "confident": 0.5, "mean_risk": 0.0}
    assert s["boroughs"]["3"]["confident"] == 1.0
