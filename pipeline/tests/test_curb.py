import json

from nycparking import curb, fines, schema


def rule(kind, **over):
    base = {
        "blockface_id": "A",
        "kind": kind,
        "windows": [{"weekday": 0, "start_min": 480, "end_min": 570}],
        "limit_min": None,
        "months": None,
        "school_days": False,
        "coverage": 1.0,
        "source": "signs",
        "text": "",
    }
    return base | over


def test_rule_item_fines_depend_on_zone():
    assert curb.rule_item(rule("meter"), fines.ZONE_M96)["f"] == 65
    assert curb.rule_item(rule("meter"), fines.ZONE_OTHER)["f"] == 35


def test_rule_item_optional_keys():
    item = curb.rule_item(rule("cleaning"), fines.ZONE_M96)
    assert item == {"k": "cleaning", "f": 65, "w": [[0, 480, 570]], "c": 1.0}
    item = curb.rule_item(
        rule("meter", limit_min=120, months=[5, 6], school_days=True, source="tickets"),
        fines.ZONE_M96,
    )
    assert (item["l"], item["m"], item["s"], item["t"]) == (120, [5, 6], 1, 1)


def test_commercial_meter_has_its_own_fine():
    assert curb.rule_item(rule("commercial"), fines.ZONE_M96)["f"] == 95
    assert curb.rule_item(rule("commercial", limit_min=180), fines.ZONE_M96)["f"] == 115


def test_bus_stop_sign_and_stop_become_one_item():
    signed = rule("no_standing", text="NO STANDING BUS STOP")
    items = curb.curb_items([signed], hydrants=0, stops=1, zone=fines.ZONE_M96)
    assert [(i["k"], i["n"], i["f"]) for i in items] == [("bus_stop", 1, 115)]


def test_items_in_panel_order():
    rules = [rule("meter"), rule("no_stopping"), rule("cleaning")]
    items = curb.curb_items(rules, hydrants=2, stops=1, zone=fines.ZONE_M96)
    assert [i["k"] for i in items] == ["hydrant", "bus_stop", "no_stopping", "cleaning", "meter"]
    assert items[0]["n"] == 2


def test_every_rule_kind_has_a_fine_and_an_order():
    from nycparking import rules

    for kind in rules.KINDS:
        assert kind in curb.KIND_ORDER
        assert fines.fine(curb.RULE_CODES[kind], fines.ZONE_M96) is not None


def test_build_features():
    source = {
        "features": [
            {
                "type": "Feature",
                "geometry": {
                    "type": "LineString",
                    "coordinates": [[-73.97, 40.78], [-73.97, 40.781]],
                },
                "properties": {"blockface_id": bf, "boro": 1, "street": "Broadway", "precinct": 20},
            }
            for bf in ("A", "B")
        ]
    }
    points = {
        "hydrant": [("A", -73.97, 40.78), (None, -73.96, 40.79)],
        "sign": [("A", -73.97, 40.7805)],
    }
    lines, dots = curb.build_features(source, [rule("cleaning")], {"A": 2}, points)

    a, b = (f["properties"] for f in lines["features"])
    assert set(a) == set(schema.CURB_LINE_PROPERTIES)
    assert [i["k"] for i in json.loads(a["items"])] == ["hydrant", "cleaning"]
    assert (a["conf"], b["conf"], b["items"]) == (2, 0, "[]")
    # Off-curb points are still drawn, signs first so hydrants sit on top.
    assert [f["properties"]["kind"] for f in dots["features"]] == ["sign", "hydrant", "hydrant"]


def test_snapping_prefers_the_stops_own_street():
    con = curb.rules._connect()
    # Two crossing curbs; the stop is closer to the cross street's.
    con.sql("""
        create temp table bf as
        select 'broadway' as blockface_id, 'Broadway' as street,
               st_transform(st_geomfromtext('LINESTRING (-73.9800 40.7800, -73.9800 40.7810)'),
                            'EPSG:4326', 'EPSG:2263', always_xy := true) as g
        union all
        select 'w86', 'W 86th St',
               st_transform(st_geomfromtext('LINESTRING (-73.9800 40.7801, -73.9790 40.7801)'),
                            'EPSG:4326', 'EPSG:2263', always_xy := true)
    """)
    curb.rules.index_blockfaces(con)
    stops = """(select '1' as stop_id, 'BROADWAY/W 86 ST' as stop_name,
                       '40.78012' as latitude, '-73.97995' as longitude)"""
    assert [r[0] for r in curb.load_bus_stops(con, stops)] == ["broadway"]
    hydrant = "(select 'h' as unitid, '40.78011' as latitude, '-73.97995' as longitude)"
    assert [r[0] for r in curb.load_hydrants(con, hydrant)] == ["w86"]


def test_tippecanoe_command_has_two_named_layers(tmp_path):
    cmd = curb.tippecanoe_command(
        tmp_path / "curbs.geojson", tmp_path / "points.geojson", tmp_path / "curb.pmtiles"
    )
    assert not any(a.startswith("--layer=") for a in cmd)
    assert cmd[-2:] == [
        "--named-layer=curbs:/in/curbs.geojson",
        "--named-layer=curbpoints:/in/points.geojson",
    ]
