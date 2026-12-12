import pytest

from nycparking import match, schema

# A small made-up grid. Amsterdam Ave (code 11710) runs north along lon -73.98, crossed
# by W 1st St (code 1) at lat 40.780, W 2nd St (2) at 40.781 and W 3rd St (3) at 40.782.
# Block A (1st-2nd): even numbers on the east side, odd on the west.
# Block B (2nd-3rd): a park on the west side (no numbers), odd numbers on the east.
E, W = -73.97995, -73.98005
X0, X1 = -73.9799, -73.979  # cross street from the avenue eastward
BLOCKFACES = [
    # id, street_code, street, side, from codes, to codes, low, high, segments, line
    ("A_E", 11710, "Amsterdam Ave", "E", [1], [2], 100, 120, ["A"], [(E, 40.7801), (E, 40.7809)]),
    ("A_W", 11710, "Amsterdam Ave", "W", [2], [1], 101, 121, ["A"], [(W, 40.7809), (W, 40.7801)]),
    ("B_E", 11710, "Amsterdam Ave", "E", [2], [3], 201, 219, ["B"], [(E, 40.7811), (E, 40.7819)]),
    ("B_W", 11710, "Amsterdam Ave", "W", [3], [2], None, None, ["B"], [(W, 40.7819), (W, 40.7811)]),
    ("S1", 1, "W 1st St", "S", [11710], [], 1, 9, ["S1"], [(X0, 40.78005), (X1, 40.78005)]),
    ("S2", 2, "W 2nd St", "S", [11710], [], 1, 9, ["S2"], [(X0, 40.78105), (X1, 40.78105)]),
]  # fmt: skip

# summons, street_name, code1, code2, code3, front_or_opposite, house_number, intersecting
TICKETS = [
    ("house_front", "AMSTERDAM AVE", 11710, 1, 2, "F", "104", None),
    ("house_opposite", "AMSTERDAM AVE", 11710, 1, 2, "O", "104", None),
    ("house_odd", "AMSTERDAM AVE", 11710, 1, 2, "F", "107", None),
    ("house_park_block", "AMSTERDAM AVE", 11710, 2, 3, "F", "204", None),
    ("cross_odd", "AMSTERDAM AVE", 11710, 2, 1, "F", "999", None),
    ("cross_opposite", "AMSTERDAM AVE", 11710, 1, 2, "O", "999", None),
    ("cross_no_house", "AMSTERDAM AVE", 11710, 1, 2, "F", None, None),
    ("name_only", "AMSTERDAM AVE", None, None, None, "F", "106", None),
    ("inter_e_north", "AMSTERDAM AVE", 11710, None, None, "I", "E", "20ft N/of W 1st St"),
    ("inter_w_south", "AMSTERDAM AVE", 11710, None, None, "I", "W", "15ft S/of W 2nd St"),
    ("inter_truncated", "AMSTERDAM AVE", 11710, None, None, "I", "W", "15ft S/of W 2nd S"),
    ("inter_nothing_south", "AMSTERDAM AVE", 11710, None, None, "I", "E", "20ft S/of W 1st St"),
    ("inter_street", "W 1 ST", 1, None, None, "I", "S", "30ft E/of Amsterdam"),
    ("unknown_street", "NOWHERE", 99999, 1, 2, "F", "104", None),
    # Free text, no house number or codes: the block, not the side (block_only).
    ("free_north", "AMSTERDAM AVE", None, None, None, None, None, "VE 80' N/O WEST 1 ST"),
    ("free_north_2", "AMSTERDAM AVE", None, None, None, None, None, "VE 5' N/O WEST 2 S"),
    ("free_nothing_south", "AMSTERDAM AVE", None, None, None, None, None, "VE 5' S/O WEST 1"),
    ("free_cut_number", "AMSTERDAM AVE", None, None, None, None, None, "VE 100' S/O WEST 10"),
]

EXPECTED = {
    "house_front": ("A_E", "house"),
    "house_opposite": ("A_W", "house"),
    "house_odd": ("A_W", "house"),
    "house_park_block": ("B_E", "house"),  # even number, but the other side is a park
    "cross_odd": ("A_W", "cross_streets"),
    "cross_opposite": ("A_E", "cross_streets"),  # odd address, car across the street
    "cross_no_house": (None, None),  # side unknown
    "name_only": ("A_E", "house"),  # street code filled in from the name
    "inter_e_north": ("A_E", "intersection"),
    "inter_w_south": ("A_W", "intersection"),
    "inter_truncated": ("A_W", "intersection"),
    "inter_nothing_south": (None, None),
    "inter_street": ("S1", "intersection"),
    "unknown_street": (None, None),
    "free_north": (None, None),
    "free_north_2": (None, None),
    "free_nothing_south": (None, None),
    "free_cut_number": (None, None),
}

# block_only: the curbs each side-less ticket could be on.
EXPECTED_BLOCK = {
    "cross_no_house": {"A_E", "A_W"},
    "free_north": {"A_E", "A_W"},  # starts at W 1st St, runs north
    "free_north_2": {"B_E", "B_W"},  # starts at W 2nd St, runs north
}


@pytest.fixture
def con():
    con = match._connect()
    rows = []
    for bid, code, street, side, fc, tc, lo, hi, segs, line in BLOCKFACES:
        wkt = "LINESTRING(" + ", ".join(f"{x} {y}" for x, y in line) + ")"
        rows.append((bid, code, street, side, fc, tc, lo, hi, segs, wkt))
    con.sql(
        "create table bf_src (blockface_id varchar, street_code integer, street varchar, "
        "side varchar, from_street_codes integer[], to_street_codes integer[], "
        "low_house integer, high_house integer, segment_ids varchar[], wkt varchar)"
    )
    con.executemany("insert into bf_src values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", rows)
    con.sql(
        "create table tk_src (summons_number varchar, fiscal_year smallint, "
        "street_name varchar, street_code1 integer, street_code2 integer, "
        "street_code3 integer, front_or_opposite varchar, house_number varchar, "
        "intersecting_street varchar)"
    )
    con.executemany(
        "insert into tk_src values (?, 2026, ?, ?, ?, ?, ?, ?, ?)", [list(t) for t in TICKETS]
    )
    match.prepare_blockfaces(
        con, "(select * exclude (wkt), st_geomfromtext(wkt) as geometry from bf_src)"
    )
    match.prepare_tickets(con, "tk_src")
    match.match(con)
    return con


def test_every_ticket_gets_one_row(con):
    rows = con.sql("select summons_number from m").fetchall()
    assert sorted(r[0] for r in rows) == sorted(t[0] for t in TICKETS)


@pytest.mark.parametrize("summons", [t[0] for t in TICKETS])
def test_match(con, summons):
    got = con.sql(
        "select blockface_id, match_method from m where summons_number = ?", params=[summons]
    ).fetchall()[0]
    assert got == EXPECTED[summons]


def test_block_only(con):
    match.block_only(con)
    got: dict[str, set[str]] = {}
    for summons, bf_id in con.sql("select summons_number, blockface_id from m_block").fetchall():
        got.setdefault(summons, set()).add(bf_id)
    # Not here: matched tickets, no block south of W 1st St, a cut-off street number.
    assert got == EXPECTED_BLOCK


def test_block_only_columns_contract():
    assert list(schema.BLOCK_ONLY_COLUMNS) == ["summons_number", "fiscal_year", "blockface_id"]


def test_opposite_sides_are_paired(con):
    pairs = dict(con.sql("select blockface_id, opposite_id from bf").fetchall())
    assert pairs["A_E"] == "A_W" and pairs["A_W"] == "A_E"
    assert pairs["S1"] is None


@pytest.mark.parametrize(
    "name, key",
    [
        ("W 110th St", "W110ST"),
        ("W 110 ST", "W110ST"),
        ("w 1st st", "W1ST"),
        ("W 1 ST", "W1ST"),
        ("West End A", "WESTENDA"),
        ("5TH AVE", "5AVE"),
        ("FIRST AVE", "FIRSTAVE"),
        (None, None),
    ],
)
def test_norm_name_python_and_sql_agree(name, key):
    assert match.norm_name(name) == key
    con = match._connect()
    assert con.sql("select norm_name(?)", params=[name]).fetchall()[0][0] == key


def test_output_columns_match_contract():
    assert list(schema.MATCH_COLUMNS) == [
        "summons_number",
        "fiscal_year",
        "blockface_id",
        "match_method",
    ]
    assert set(match.METHODS) <= {
        "house",
        "cross_streets",
        "intersection",
        "intersection_nearby",
    }
