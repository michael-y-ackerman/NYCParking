import dataclasses

from nycparking import blockfaces, sample_risk, schema


def _blockface(street: str, side: str) -> dict:
    return {
        "type": "Feature",
        "geometry": {"type": "LineString", "coordinates": [[-73.98, 40.78], [-73.979, 40.781]]},
        "properties": {
            "blockface_id": f"000000{side}",
            "street": street,
            "from_street": "W 72nd St",
            "to_street": "W 73rd St",
            "side": side,
        },
    }


SOURCE = {
    "type": "FeatureCollection",
    "features": [_blockface("Amsterdam Ave", "E"), _blockface("W 74th St", "N")],
}


def test_sample_risk_matches_contract():
    data = sample_risk.build(SOURCE)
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
    assert sample_risk.build(SOURCE) == sample_risk.build(SOURCE)


def test_blockface_builder_covers_contract():
    # build() writes these Blockface fields (geometry comes from the curb line).
    fields = {f.name for f in dataclasses.fields(blockfaces.Blockface)}
    assert set(schema.BLOCKFACE_COLUMNS) - {"geometry", "precinct"} <= fields
