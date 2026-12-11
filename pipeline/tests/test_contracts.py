import dataclasses

from nycparking import blockfaces, sample_risk, schema


def test_sample_risk_matches_contract():
    data = sample_risk.build()
    assert data["features"], "sample should not be empty"
    fixed = {k for k in schema.RISK_PROPERTIES if k != "h{n}"}
    hourly = {f"h{n}" for n in range(schema.HOURS_PER_WEEK)}
    for f in data["features"]:
        props = f["properties"]
        assert set(props) == fixed | hourly
        assert f["geometry"]["type"] == "LineString"
        assert props["conf"] in (0, 1, 2)
        assert props["side"] in ("N", "S", "E", "W")
        assert all(0 <= props[h] <= 1 for h in hourly)


def test_sample_risk_is_deterministic():
    assert sample_risk.build() == sample_risk.build()


def test_blockface_builder_covers_contract():
    # build() writes these Blockface fields (geometry comes from the curb line).
    fields = {f.name for f in dataclasses.fields(blockfaces.Blockface)}
    assert set(schema.BLOCKFACE_COLUMNS) - {"geometry", "precinct"} <= fields
