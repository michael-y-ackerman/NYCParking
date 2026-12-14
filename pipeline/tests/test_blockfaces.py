import math
import struct

import pytest

from nycparking import blockfaces as bf
from nycparking.blockfaces import Segment


def _linestring_wkb(pts):
    return struct.pack("<BII", 1, 2, len(pts)) + b"".join(struct.pack("<dd", *p) for p in pts)


def _circular_wkb(pts):
    return struct.pack("<BII", 1, 8, len(pts)) + b"".join(struct.pack("<dd", *p) for p in pts)


# --- geometry ---------------------------------------------------------------


def test_wkb_linestring():
    assert bf.wkb_to_points(_linestring_wkb([(0, 0), (10, 0), (10, 5)])) == [
        (0, 0),
        (10, 0),
        (10, 5),
    ]


@pytest.mark.parametrize("mid", [(0.0, 100.0), (0.0, -100.0)])
def test_wkb_multicurve_with_arc(mid):
    # MultiCurve > CompoundCurve > [CircularString half circle, LineString]
    arc = _circular_wkb([(100.0, 0.0), mid, (-100.0, 0.0)])
    line = _linestring_wkb([(-100.0, 0.0), (-100.0, -50.0)])
    compound = struct.pack("<BII", 1, 9, 2) + arc + line
    multi = struct.pack("<BII", 1, 11, 1) + compound
    pts = bf.wkb_to_points(multi)
    assert pts[0] == (100.0, 0.0) and pts[-1] == (-100.0, -50.0)
    arc_pts = pts[:-1]
    assert len(arc_pts) > 10
    assert all(abs(math.hypot(x, y) - 100) < 1e-6 for x, y in arc_pts)
    # The arc goes through the middle point's side of the circle.
    assert all(y * mid[1] >= -1e-6 for _, y in arc_pts)


def test_wkb_rejects_points():
    with pytest.raises(ValueError):
        bf.wkb_to_points(struct.pack("<BIdd", 1, 1, 0, 0))


def test_offset_moves_line_to_the_right():
    assert bf.offset_polyline([(0, 0), (10, 0)], 2) == [(0, -2), (10, -2)]
    # Right-angle corner: the miter point keeps both sides 2 away.
    out = bf.offset_polyline([(0, 0), (10, 0), (10, -10)], 2)
    assert out[1] == pytest.approx((8, -2))


def test_trim():
    assert bf.trim_polyline([(0, 0), (10, 0), (20, 0)], 5, 12) == [(5, 0), (8, 0)]
    short = [(0, 0), (1, 0)]
    assert bf.trim_polyline(short, 5, 5) == short


@pytest.mark.parametrize(
    "pts, side",
    [
        ([(0, 0), (0, 10)], "E"),  # heading north, curb on the right = east side
        ([(0, 10), (0, 0)], "W"),
        ([(0, 0), (10, 0)], "S"),
        ([(10, 0), (0, 0)], "N"),
        # Manhattan avenue, about 29 degrees east of north: still the east side.
        ([(0, 0), (math.sin(math.radians(29)), math.cos(math.radians(29)))], "E"),
    ],
)
def test_compass_side(pts, side):
    assert bf.compass_side(pts) == side


# --- names ------------------------------------------------------------------


@pytest.mark.parametrize(
    "lion, shown",
    [
        ("WEST   86 STREET", "W 86th St"),
        ("WEST 101 STREET", "W 101st St"),
        ("WEST 112 STREET", "W 112th St"),
        ("WEST 63 STREET", "W 63rd St"),
        ("AMSTERDAM AVENUE", "Amsterdam Ave"),
        ("WEST END AVENUE", "West End Ave"),
        ("CENTRAL PARK WEST", "Central Park West"),
        ("BROADWAY", "Broadway"),
        ("RIVERSIDE DRIVE", "Riverside Dr"),
        ("DUKE ELLINGTON BOULEVARD", "Duke Ellington Blvd"),
        ("ST NICHOLAS AVENUE", "St Nicholas Ave"),
    ],
)
def test_display_name(lion, shown):
    assert bf.display_name(lion) == shown


# --- chaining ---------------------------------------------------------------
#
#   An avenue (code 111710) running north along x=0 from 1st St (y=0) to 2nd St
#   (y=200), split mid-block at y=100 (node M). Two segments are digitized in
#   opposite directions. Streets cross at y=0 and y=200.
#
#        W2 ---- B ---- E2      2nd St  (code 100002)
#                |
#                M              mid-block node (not an intersection)
#                |
#        W1 ---- A ---- E1      1st St  (code 100001)


def _grid():
    return [
        # Avenue: A -> M (digitized northbound), then B -> M (southbound).
        Segment("0000001", "AMSTERDAM AVENUE", "111710", "A", "M", [(0, 0), (0, 100)],
                left_lo=101, left_hi=111, right_lo=100, right_hi=110, width_ft=60),
        Segment("0000002", "AMSTERDAM AVENUE", "111710", "B", "M", [(0, 200), (0, 100)],
                left_lo=112, left_hi=120, right_lo=113, right_hi=121, width_ft=60),
        Segment("0000003", "WEST    1 STREET", "100001", "W1", "A", [(-100, 0), (0, 0)]),
        Segment("0000004", "WEST    1 STREET", "100001", "A", "E1", [(0, 0), (100, 0)]),
        Segment("0000005", "WEST    2 STREET", "100002", "W2", "B", [(-100, 200), (0, 200)]),
        Segment("0000006", "WEST    2 STREET", "100002", "B", "E2", [(0, 200), (100, 200)]),
    ]  # fmt: skip


def test_avenue_block_is_merged_through_midblock_node():
    faces = [f for f in bf.build_blockfaces(_grid()) if f.street_code == 11710]
    assert len(faces) == 2  # one per side, not one per segment
    by_side = {f.side: f for f in faces}
    assert set(by_side) == {"E", "W"}

    east = by_side["E"]  # curb on the right = walking north
    assert east.street == "Amsterdam Ave"
    assert east.segment_ids == ["0000001", "0000002"]
    assert east.from_street == "W 1st St" and east.from_street_codes == [1]
    assert east.to_street == "W 2nd St" and east.to_street_codes == [2]
    # Seg 1's right side (even 100-110) + seg 2's left side, walked backwards (112-120).
    assert (east.low_house, east.high_house) == (100, 120)
    assert east.length_ft == pytest.approx(200)
    assert east.centerline == [(0, 0), (0, 100), (0, 200)]
    # Curb line: shifted 30 ft east (half the street width), trimmed at each end by the
    # cross street's half width (15, the default) plus the gap.
    assert east.curb == [pytest.approx((30, 21)), (30, 100), pytest.approx((30, 179))]

    west = by_side["W"]
    assert west.from_street == "W 2nd St" and west.to_street == "W 1st St"
    assert (west.low_house, west.high_house) == (101, 121)


def test_curbs_stop_clear_of_a_wider_cross_street():
    segs = [
        Segment("0000001", "A STREET", "100001", "DEAD", "A", [(-300, 0), (0, 0)]),
        Segment("0000002", "AN AVENUE", "100002", "A", "X", [(0, 0), (0, 300)], width_ft=60),
    ]
    faces = bf.build_blockfaces(segs)
    north = next(f for f in faces if f.segment_ids == ["0000001"] and f.side == "N")
    # Offset 15 ft. Dead end at x=-300: trimmed by its own offset. Avenue at x=0: stops
    # 30 ft (half the avenue) + 6 ft short, clear of the avenue's curb line at x=-30.
    assert north.curb == [pytest.approx((-36, 15)), pytest.approx((-285, 15))]


def test_slanted_cross_street_needs_a_longer_trim():
    east, north, south = (1.0, 0.0), (0.0, 1.0), (0.0, -1.0)
    gap = bf.CORNER_GAP_FT
    # Right angle: half width plus the gap, whichever side the curb is on.
    for side in (north, south):
        assert bf.clearance_trim(east, side, 15, north, 30) == pytest.approx(30 + gap)
    # 45 degrees: the curb on the tight side of the corner starts much farther out.
    slant = (math.sqrt(0.5), math.sqrt(0.5))
    assert bf.clearance_trim(east, north, 15, slant, 30) == pytest.approx(
        (30 + gap) * math.sqrt(2) + 15
    )
    assert bf.clearance_trim(east, south, 15, slant, 30) == pytest.approx(
        (30 + gap) * math.sqrt(2) - 15
    )


def test_street_that_changes_name_is_not_a_cross_street():
    segs = [
        Segment("0000001", "WEST 86 STREET", "100001", "DEAD", "A", [(-300, 0), (0, 0)]),
        Segment("0000002", "86 ST TRANSVERSE", "100002", "A", "X", [(0, 0), (300, 5)]),
    ]
    faces = bf.build_blockfaces(segs)
    face = next(f for f in faces if f.segment_ids == ["0000001"] and f.side == "N")
    # Trimmed by its own offset at both ends, like a dead end.
    assert face.curb == [pytest.approx((-15, 15)), pytest.approx((-285, 15))]


def test_short_block_keeps_a_line():
    segs = [
        Segment("0000001", "A STREET", "100001", "A", "B", [(0, 0), (50, 0)]),
        Segment("0000002", "LEFT AVENUE", "100002", "A", "X", [(0, 0), (0, 99)], width_ft=70),
        Segment("0000003", "RIGHT AVENUE", "100003", "B", "Y", [(50, 0), (50, 99)], width_ft=70),
    ]
    face = next(f for f in bf.build_blockfaces(segs) if f.segment_ids == ["0000001"])
    assert bf.polyline_length(face.curb) == pytest.approx(50 * (1 - 2 * bf.MAX_TRIM_SHARE))


def test_every_segment_side_used_exactly_once():
    faces = bf.build_blockfaces(_grid())
    sides = [(sid, f.blockface_id) for f in faces for sid in f.segment_ids]
    assert len(sides) == 2 * len(_grid())
    assert len({f.blockface_id for f in faces}) == len(faces)
    # Cross streets: 4 half-blocks of street, each with two sides; avenue merged: 2.
    assert len(faces) == 4 * 2 + 2


def test_cross_streets_have_the_avenue():
    faces = bf.build_blockfaces(_grid())
    first_st = [f for f in faces if f.street_code == 1]
    assert {f.street for f in first_st} == {"W 1st St"}
    for f in first_st:
        # Ends at the avenue on one side and a dead end (no cross street) on the other.
        assert sorted([f.from_street_codes, f.to_street_codes]) == [[], [11710]]


def test_unparkable_segments_make_no_blockfaces_but_still_split():
    segs = _grid()
    # A highway ramp meeting the avenue at the mid-block node M.
    segs.append(Segment("0000007", "RAMP", "199999", "M", "R1", [(0, 100), (50, 120)],
                        parkable=False))  # fmt: skip
    faces = bf.build_blockfaces(segs)
    assert not [f for f in faces if f.street_code == 99999]
    assert len([f for f in faces if f.street_code == 11710]) == 4  # split at M


def test_loop_without_intersections():
    # A circular drive: two segments forming a closed loop, nothing else.
    segs = [
        Segment("0000010", "CIRCLE DRIVE", "155555", "P", "Q", [(0, 0), (10, 10), (20, 0)]),
        Segment("0000011", "CIRCLE DRIVE", "155555", "Q", "P", [(20, 0), (10, -10), (0, 0)]),
    ]
    faces = bf.build_blockfaces(segs)
    assert len(faces) == 2
    assert all(len(f.segment_ids) == 2 for f in faces)
    assert faces[0].street == "Circle Dr"


@pytest.mark.parametrize(
    "street,traffic,expected",
    [
        ("BIKE PATH", "P", True),
        ("EAST 103 STREET FOOTBRIDGE", "P", True),
        ("WEST 151 STREET PEDESTRIAN OVPS", "P", True),
        ("WEST 64 STREET", "P", False),  # marked pedestrian, but ticketed curbs
        ("BRIDLE PATH", "T", False),  # a path-like name alone isn't enough
        ("AMSTERDAM AVENUE", None, False),
    ],
)
def test_is_foot_path(street, traffic, expected):
    assert bf.is_foot_path(street, traffic) is expected


# --- divided streets --------------------------------------------------------


def _divided():
    """A north-running avenue with no width of its own, and a 40 ft roadbed on each side."""
    avenue = Segment("0000001", "BROADWAY", "113610", "A", "B", [(0, 0), (0, 300)])
    roadbeds = [
        Segment("0000002", "BROADWAY", "113610", "C", "D", [(30, 0), (30, 300)], width_ft=40),
        # Digitized southbound, as one-way roadbeds are.
        Segment("0000003", "BROADWAY", "113610", "E", "F", [(-32, 300), (-32, 0)], width_ft=40),
    ]
    return avenue, roadbeds


def test_divided_street_curbs_are_at_the_roadbeds_outer_edges():
    avenue, roadbeds = _divided()
    bf.add_outer_widths([avenue], roadbeds)
    assert avenue.outer_ft == (52, 50)  # left, right of northbound travel
    faces = {f.side: f for f in bf.build_blockfaces([avenue])}
    assert {x for x, _ in faces["E"].curb} == {50}
    assert {x for x, _ in faces["W"].curb} == {-52}
    # No cross street: the ends are trimmed by no more than an ordinary street's offset.
    assert faces["E"].curb[0] == pytest.approx((50, bf.MAX_OFFSET_FT))


def test_cross_streets_stop_clear_of_a_divided_street():
    avenue, roadbeds = _divided()
    bf.add_outer_widths([avenue], roadbeds)
    street = Segment("0000004", "WEST 90 STREET", "100090", "W", "A", [(-300, 0), (0, 0)])
    face = next(
        f
        for f in bf.build_blockfaces([avenue, street])
        if f.segment_ids == ["0000004"] and f.side == "N"
    )
    assert face.curb[0] == pytest.approx((-52 - bf.CORNER_GAP_FT, 15))


def test_one_roadbed_sets_both_curbs():
    avenue, roadbeds = _divided()
    bf.add_outer_widths([avenue], roadbeds[:1])
    assert avenue.outer_ft == (None, 50)
    assert {abs(x) for f in bf.build_blockfaces([avenue]) for x, _ in f.curb} == {50}


@pytest.mark.parametrize(
    "code, points",
    [
        ("199999", [(30, 0), (30, 300)]),  # another street
        ("113610", [(0, 150), (100, 150)]),  # runs across, not alongside
        ("113610", [(200, 0), (200, 300)]),  # too far away
    ],
)
def test_unrelated_roadbeds_are_ignored(code, points):
    avenue, _ = _divided()
    bf.add_outer_widths([avenue], [Segment("0000002", "X", code, "C", "D", points, width_ft=40)])
    assert avenue.outer_ft == (None, None)


def test_street_with_its_own_width_ignores_roadbeds():
    avenue, roadbeds = _divided()
    avenue.width_ft = 60
    bf.add_outer_widths([avenue], roadbeds)
    assert avenue.outer_ft == (None, None)


# --- crossing curbs ---------------------------------------------------------


def test_curbs_crossing_near_their_ends_are_cut_back():
    across = [(0.0, 0.0), (100.0, 0.0)]
    up = [(90.0, -10.0), (90.0, 90.0)]
    gap = bf.CORNER_GAP_FT
    cut_across, cut_up = bf.uncross_curbs([across, up])
    assert cut_across == [(0, 0), pytest.approx((90 - gap, 0))]
    assert cut_up == [pytest.approx((90, gap)), (90, 90)]


def test_a_crossing_mid_block_is_left_alone():
    # An overpass: neither curb ends here. A T: only the stem is cut.
    across = [(0.0, 0.0), (400.0, 0.0)]
    over = [(200.0, -200.0), (200.0, 200.0)]
    assert bf.uncross_curbs([across, over]) == [across, over]
    stem = [(200.0, -10.0), (200.0, 200.0)]
    cut_across, cut_stem = bf.uncross_curbs([across, stem])
    assert cut_across == across
    assert cut_stem == [pytest.approx((200, bf.CORNER_GAP_FT)), (200, 200)]
