import copy
import gzip
import json
import struct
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
        (lambda d: d["features"][0]["properties"].pop("h"), "missing h"),
        (lambda d: d["features"][0]["properties"].pop("conf"), "missing conf"),
        (lambda d: d["features"][0]["properties"].update(h="#" * 167), "h is not 168"),
        (lambda d: d["features"][0]["properties"].update(h="#" * 167 + "\\"), "h is not 168"),
        (lambda d: d["features"][0]["properties"].update(h=[0.1] * 168), "h is not 168"),
        (lambda d: d["features"][0]["properties"].update(h=None), "h is not 168"),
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
    assert f"--minimum-zoom={schema.RISK_TILE_ZOOM}" in cmd
    assert f"--maximum-zoom={schema.RISK_TILE_ZOOM}" in cmd
    # Nothing may be dropped to save space.
    for flag in ("--drop-rate=1", "--no-feature-limit", "--no-tile-size-limit"):
        assert flag in cmd
    assert cmd[-1] == "/in/risk.geojson"


def test_tippecanoe_command_needs_pmtiles_output(tmp_path):
    with pytest.raises(ValueError, match="pmtiles"):
        tiles.tippecanoe_command(tmp_path / "risk.geojson", tmp_path / "risk.mbtiles")


def test_tippecanoe_command_layer_and_name(tmp_path):
    cmd = tiles.tippecanoe_command(
        tmp_path / "a.geojson", tmp_path / "b.pmtiles", layer="other", name="Other"
    )
    assert "--layer=other" in cmd and "--name=Other" in cmd


def test_decode_command(tmp_path):
    cmd = tiles.decode_command(tmp_path / "risk.pmtiles", [(14, 1, 2), (14, 3, 4)])
    assert f"{tmp_path.resolve()}:/tiles:ro" in cmd
    assert "tippecanoe-decode" in cmd[cmd.index("-c") + 1]
    assert cmd[-7:] == ["/tiles/risk.pmtiles", "14", "1", "2", "14", "3", "4"]


# --- the packed hourly values (schema) -----------------------------------------


def test_pack_hourly_round_trip():
    values = [0, 0.001, 0.01, 0.05, 0.3, 0.8, 1] + [0.02] * 161
    packed = schema.pack_hourly(values)
    assert len(packed) == 168 and set(packed) <= set(schema.RISK_LEVEL_CHARS)
    assert packed[0] == "#" and packed[6] == "~"
    # web/src/risk.test.ts expects the same string for the same values (0.25 after these).
    assert schema.pack_hourly(values[:7] + [0.25] * 161)[:8] == "#&,7Tt~P"
    back = schema.unpack_hourly(packed)
    assert back[0] == 0 and back[6] == 1
    # The square scale is finest near 0, where small values add up over long stays.
    for p, q in zip(values, back, strict=True):
        assert abs(p - q) <= max(0.0006, 0.12 * p)


def test_risk_levels_need_no_json_escaping():
    assert len(schema.RISK_LEVEL_CHARS) == 91
    assert json.dumps(schema.RISK_LEVEL_CHARS)[1:-1] == schema.RISK_LEVEL_CHARS


def test_pack_hourly_rejects_bad_input():
    with pytest.raises(ValueError):
        schema.pack_hourly([0.1] * 167)
    with pytest.raises(ValueError):
        schema.pack_hourly([1.2] + [0.0] * 167)
    with pytest.raises(ValueError):
        schema.unpack_hourly(" " * 168)


# --- sampling tiles to check ----------------------------------------------------


def test_tile_of():
    assert tiles.tile_of(0.001, -0.001, 1) == (1, 1, 1)
    assert tiles.tile_of(-179.9, 85, 2) == (2, 0, 0)
    # W 79th St at the Henry Hudson Pkwy, found in this tile by tippecanoe-decode.
    assert tiles.tile_of(-73.9875, 40.7878, 14) == (14, 4824, 6155)


def test_sample_tiles_is_repeatable_and_capped():
    points = {f"{i:04d}": (-74.0 + i * 0.002, 40.7) for i in range(500)}
    a = tiles.sample_tiles(points, sample=100, max_tiles=5)
    assert a == tiles.sample_tiles(points, sample=100, max_tiles=5)
    assert len(a) == 5
    for tile, ids in a.items():
        assert all(tiles.tile_of(*points[i], 14) == tile for i in ids)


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
    a["properties"]["h"] = "~" + a["properties"]["h"][1:]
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
    assert found == {"tiles": 1, "features": 2}
    head = tiles.read_header(out)
    assert (head["min_zoom"], head["max_zoom"]) == (14, 14)


@pytest.mark.skipif(not _image_ready(), reason="Docker or the tippecanoe image isn't available")
def test_check_tiles_catches_a_changed_value(tmp_path):
    src = tmp_path / "risk.geojson"
    data = _risk()
    src.write_text(json.dumps(data), encoding="utf-8")
    out = tmp_path / "risk.pmtiles"
    tiles.build_tiles(src, out, check=False)
    expected = tiles.validate_risk(data)
    expected["0000001E"]["conf"] = 9
    points = {f["properties"]["id"]: tiles.first_point(f["geometry"]) for f in data["features"]}
    with pytest.raises(tiles.DockerError, match="changed properties"):
        tiles.check_tiles(out, expected, points)
    with pytest.raises(tiles.DockerError, match="input has 3"):
        tiles.check_tiles(out, {**expected, "extra": {}}, {**points, "extra": (0, 0)})


# --- coverage outline (W15) ---------------------------------------------------


def _write_lines(path, lines) -> None:
    features = [
        {"type": "Feature", "properties": {}, "geometry": {"type": "LineString", "coordinates": c}}
        for c in lines
    ]
    path.write_text(json.dumps({"type": "FeatureCollection", "features": features}))


def _covered(outline: dict, lon: float, lat: float) -> bool:
    for polygon in outline["coordinates"]:
        crossings = 0
        for ring in polygon:
            for (x1, y1), (x2, y2) in zip(ring, ring[1:], strict=False):
                if (y1 > lat) != (y2 > lat) and lon < x1 + (lat - y1) * (x2 - x1) / (y2 - y1):
                    crossings += 1
        if crossings % 2:
            return True
    return False


def _square(lon: float, lat: float, size: float) -> list:
    return [
        [lon, lat],
        [lon + size, lat],
        [lon + size, lat + size],
        [lon, lat + size],
        [lon, lat],
    ]


def test_coverage_outline_reaches_the_radius_and_no_further(tmp_path):
    path = tmp_path / "risk.geojson"
    _write_lines(path, [[[-73.98, 40.78], [-73.978, 40.78]]])  # ~170 m, west to east
    outline = tiles.coverage_outline(path, radius_m=60)
    assert outline["type"] == "MultiPolygon"
    assert _covered(outline, -73.979, 40.78)
    assert _covered(outline, -73.979, 40.78045)  # 50 m north
    assert not _covered(outline, -73.979, 40.7807)  # 78 m north


def test_coverage_outline_fills_small_holes_and_keeps_big_ones(tmp_path):
    path = tmp_path / "risk.geojson"
    # A block ring ~250 m a side (hole about 2 ha) and one ~1 km a side (about 80 ha).
    _write_lines(path, [_square(-73.99, 40.78, 0.003), _square(-73.97, 40.78, 0.011)])
    outline = tiles.coverage_outline(path)
    assert len(outline["coordinates"]) == 2
    assert _covered(outline, -73.9885, 40.7815)  # middle of the small ring
    assert not _covered(outline, -73.9645, 40.7855)  # middle of the big one


@pytest.mark.parametrize("compression", [1, 2])  # none, gzip
def test_add_metadata_keeps_the_other_sections(tmp_path, compression):
    meta = json.dumps({"name": "x"}).encode()
    if compression == 2:
        meta = gzip.compress(meta)
    sections = [b"root-directory", meta, b"leaf-directories", b"tile-data"]
    header = bytearray(127)
    header[:8] = b"PMTiles\x03"
    header[97] = compression
    header[99] = 1
    offset = 127
    for i, section in enumerate(sections):
        struct.pack_into("<QQ", header, 8 + 16 * i, offset, len(section))
        offset += len(section)
    path = tmp_path / "t.pmtiles"
    path.write_bytes(bytes(header) + b"".join(sections))

    tiles.add_metadata(path, {"coverage": {"type": "MultiPolygon", "coordinates": []}})

    data = path.read_bytes()
    values = struct.unpack("<8Q", data[8:72])
    out = [data[o : o + n] for o, n in zip(values[::2], values[1::2], strict=True)]
    assert [out[0], out[2], out[3]] == [sections[0], sections[2], sections[3]]
    assert values[-2] + values[-1] == len(data)
    assert tiles.read_header(path)["metadata"] == {
        "name": "x",
        "coverage": {"type": "MultiPolygon", "coordinates": []},
    }
