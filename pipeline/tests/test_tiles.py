import copy
import json
import subprocess

import pytest

from nycparking import sample_risk, schema, tiles


def _blockface(bf_id: str, street: str, side: str, to_street: str | None = "W 73rd St") -> dict:
    return {
        "type": "Feature",
        "geometry": {"type": "LineString", "coordinates": [[-73.98, 40.78], [-73.979, 40.781]]},
        "properties": {
            "blockface_id": bf_id,
            "street": street,
            "from_street": "W 72nd St",
            "to_street": to_street,
            "side": side,
        },
    }


def _risk() -> dict:
    """Small risk GeoJSON in the contract format (fake values from sample_risk)."""
    source = {
        "type": "FeatureCollection",
        "features": [
            _blockface("0000001E", "Amsterdam Ave", "E"),
            _blockface("0000002N", "W 74th St", "N", to_street=None),  # dead end
        ],
    }
    return sample_risk.build(source)


# --- validate_risk ----------------------------------------------------------


def test_valid_input_returns_expected_properties():
    data = _risk()
    expected = tiles.validate_risk(data)
    assert list(expected) == ["0000001E", "0000002N"]
    first = expected["0000001E"]
    assert set(first) == tiles.ALL_PROPERTIES
    assert first == data["features"][0]["properties"]


def test_null_properties_are_left_out_of_expected():
    expected = tiles.validate_risk(_risk())
    assert "to_street" not in expected["0000002N"]


@pytest.mark.parametrize(
    "break_it, message",
    [
        (lambda d: d.update(type="Feature"), "FeatureCollection"),
        (lambda d: d.update(features=[]), "no features"),
        (lambda d: d["features"][0]["properties"].pop("h100"), "missing h100"),
        (lambda d: d["features"][0]["properties"].pop("conf"), "missing conf"),
        (lambda d: d["features"][0]["properties"].update(h5=1.2), "h5 not a number"),
        (lambda d: d["features"][0]["properties"].update(h5=-0.1), "h5 not a number"),
        (lambda d: d["features"][0]["properties"].update(h5=float("nan")), "h5 not a number"),
        (lambda d: d["features"][0]["properties"].update(h5=True), "h5 not a number"),
        (lambda d: d["features"][0]["properties"].update(h5="0.3"), "h5 not a number"),
        (lambda d: d["features"][0]["properties"].update(conf=3), "conf 3"),
        (lambda d: d["features"][0]["properties"].update(side="X"), "side 'X'"),
        (lambda d: d["features"][0]["properties"].update(street=5), "street must be"),
        (lambda d: d["features"][0]["properties"].update(id=""), "non-empty string"),
        (lambda d: d["features"][1]["properties"].update(id="0000001E"), "duplicate id"),
        (lambda d: d["features"][0].update(geometry={"type": "Point"}), "geometry is Point"),
    ],
)
def test_invalid_input_is_rejected(break_it, message):
    data = copy.deepcopy(_risk())
    break_it(data)
    with pytest.raises(tiles.RiskInputError, match=message):
        tiles.validate_risk(data)


# --- commands -----------------------------------------------------------------


def test_tippecanoe_command(tmp_path):
    cmd = tiles.tippecanoe_command(tmp_path / "in" / "risk.geojson", tmp_path / "out" / "r.pmtiles")
    assert cmd[:3] == ["docker", "run", "--rm"]
    assert f"{(tmp_path / 'in').resolve()}:/in:ro" in cmd
    assert f"{(tmp_path / 'out').resolve()}:/out" in cmd
    assert cmd[cmd.index(tiles.TIPPECANOE_IMAGE) + 1] == "tippecanoe"
    assert "--output=/out/r.pmtiles" in cmd
    assert f"--layer={schema.RISK_SOURCE_LAYER}" in cmd
    assert f"--minimum-zoom={tiles.MIN_ZOOM}" in cmd
    assert f"--maximum-zoom={tiles.MAX_ZOOM}" in cmd
    # Nothing may be dropped to save space.
    for flag in ("--drop-rate=1", "--no-feature-limit", "--no-tile-size-limit"):
        assert flag in cmd
    assert cmd[-1] == "/in/risk.geojson"


def test_tippecanoe_command_needs_pmtiles_output(tmp_path):
    with pytest.raises(ValueError, match="pmtiles"):
        tiles.tippecanoe_command(tmp_path / "risk.geojson", tmp_path / "risk.mbtiles")


def test_decode_command(tmp_path):
    cmd = tiles.decode_command(tmp_path / "risk.pmtiles", 13)
    assert f"{tmp_path.resolve()}:/tiles:ro" in cmd
    assert "tippecanoe-decode" in cmd
    assert "--minimum-zoom=13" in cmd and "--maximum-zoom=13" in cmd
    assert cmd[-1] == "/tiles/risk.pmtiles"


# --- compare_decoded ----------------------------------------------------------


def _decoded(*tiles_features: list[dict], layer: str = schema.RISK_SOURCE_LAYER) -> dict:
    """The shape tippecanoe-decode prints: tiles > layers > features."""
    return {
        "type": "FeatureCollection",
        "features": [
            {
                "type": "FeatureCollection",
                "properties": {"zoom": 14, "x": i, "y": 0},
                "features": [
                    {"type": "FeatureCollection", "properties": {"layer": layer}, "features": fs}
                ],
            }
            for i, fs in enumerate(tiles_features)
        ],
    }


def _as_decoded(props: dict) -> dict:
    return {"type": "Feature", "properties": dict(props), "geometry": {}}


def test_compare_decoded_all_present():
    expected = tiles.validate_risk(_risk())
    a, b = (_as_decoded(p) for p in expected.values())
    # A block-face crossing a tile edge shows up in both tiles: counted once.
    ids, different = tiles.compare_decoded(_decoded([a, b], [a]), expected)
    assert ids == set(expected) and different == 0


def test_compare_decoded_finds_missing_and_changed():
    expected = tiles.validate_risk(_risk())
    a = _as_decoded(expected["0000001E"])
    a["properties"]["h3"] = 0.5555
    ids, different = tiles.compare_decoded(_decoded([a]), expected)
    assert expected.keys() - ids == {"0000002N"}
    assert different == 1


def test_compare_decoded_ignores_other_layers():
    expected = tiles.validate_risk(_risk())
    a = _as_decoded(expected["0000001E"])
    ids, _ = tiles.compare_decoded(_decoded([a], layer="other"), expected)
    assert ids == set()


# --- end to end (needs Docker and the tippecanoe image) -------------------------


def _image_ready() -> bool:
    if not tiles.docker_available():
        return False
    inspect = ["docker", "image", "inspect", tiles.TIPPECANOE_IMAGE]
    return subprocess.run(inspect, capture_output=True).returncode == 0


@pytest.mark.skipif(not _image_ready(), reason="Docker or the tippecanoe image isn't available")
def test_build_tiles_end_to_end(tmp_path):
    src = tmp_path / "risk.geojson"
    src.write_text(json.dumps(_risk()), encoding="utf-8")
    out = tmp_path / "tiles" / "risk.pmtiles"
    found = tiles.build_tiles(src, out)
    assert out.stat().st_size > 0
    assert found == {z: 2 for z in range(tiles.MIN_ZOOM, tiles.MAX_ZOOM + 1)}
