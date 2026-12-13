"""Parking fines by violation code, and plain-word ticket types for the web app.

Fines are DOF's schedule, "DOF Parking Violation Codes" on NYC Open Data (ncbg-6agr),
copied on 2026-12-13 from the version dated 2026-12-02. Recheck it once a year: the API is
https://data.cityofnewyork.us/resource/ncbg-6agr.json. Some fines are higher in Manhattan
at or below 96th St (meters $65 vs $35, no-parking $65 vs $60), which splits the Upper
West Side. Every past ticket is priced at today's fine: what the same ticket costs now.

Ticket types group codes the way a driver thinks about them: codes 37, 38 and 69 are all
"Parking meter". Each ticket still gets its own code's fine.
"""

import math
import re

# code: (fine in Manhattan 96th St & below, fine everywhere else), in dollars.
# Codes DOF lists at $0 (41 "miscellaneous") and codes it doesn't list (0, 94) have no fine.
FINES: dict[int, tuple[int, int]] = {
    1: (515, 515), 2: (515, 515), 3: (515, 515), 4: (115, 115), 5: (250, 250),
    6: (500, 500), 7: (50, 50), 8: (115, 115), 9: (115, 115), 10: (115, 115),
    11: (115, 115), 12: (250, 250), 13: (115, 115), 14: (115, 115), 15: (250, 250),
    16: (95, 95), 17: (95, 95), 18: (115, 115), 19: (115, 115), 20: (65, 60),
    21: (65, 65), 22: (115, 115), 23: (65, 60), 24: (65, 60), 25: (115, 115),
    26: (115, 115), 27: (180, 180), 28: (95, 95), 29: (515, 515), 30: (515, 515),
    31: (115, 115), 32: (65, 35), 33: (65, 65), 34: (65, 35), 35: (65, 35),
    36: (50, 50), 37: (65, 35), 38: (65, 35), 39: (65, 60), 40: (115, 115),
    42: (65, 35), 43: (250, 250), 44: (65, 35), 45: (115, 115), 46: (115, 115),
    47: (115, 115), 48: (115, 115), 49: (95, 95), 50: (115, 115), 51: (115, 115),
    52: (115, 115), 53: (115, 115), 54: (115, 115), 55: (115, 115), 56: (115, 115),
    57: (650, 650), 58: (65, 45), 59: (115, 115), 60: (65, 45), 61: (65, 45),
    62: (65, 45), 63: (95, 95), 64: (95, 95), 65: (95, 95), 66: (65, 45),
    67: (165, 165), 68: (65, 60), 69: (65, 35), 70: (65, 65), 71: (65, 65),
    72: (65, 65), 73: (65, 65), 74: (65, 65), 75: (65, 65), 76: (65, 65),
    77: (65, 45), 78: (65, 65), 79: (115, 115), 80: (60, 45), 81: (95, 95),
    82: (115, 115), 83: (65, 65), 84: (65, 45), 85: (65, 65), 86: (115, 115),
    87: (65, 65), 88: (115, 115), 89: (115, 115), 90: (100, 100), 91: (65, 45),
    92: (65, 45), 93: (65, 65), 95: (650, 650), 96: (95, 95), 97: (65, 45),
    98: (95, 95), 99: (105, 105),
}  # fmt: skip

# Ticket types, in plain words, and their codes. A code in no type is "Other".
TYPES: dict[str, tuple[int, ...]] = {
    "Street cleaning": (21,),
    "Parking meter": (32, 34, 37, 38, 42, 43, 44, 69),
    "No standing or no stopping": (10, 11, 13, 14, 22, 25, 26, 28, 30, 31, 64, 65, 81),
    "No parking": (20, 23, 24, 39, 68),
    "Trucks or authorized vehicles only": (16, 17, 89),
    "Double parking": (46, 47),
    "Fire hydrant": (40,),
    "Bus stop or bus lane": (5, 12, 15, 18, 19, 79),
    "Traffic lane": (45,),
    "Crosswalk, sidewalk or bike lane": (9, 48, 50, 51, 52, 53, 67),
    "Blocking a driveway": (98,),
    "Disability parking": (27,),
    "Commercial vehicle rules": (59, 78, 82, 84, 85, 86, 88),
    "Car paperwork (stickers, plates)": (70, 71, 72, 73, 74, 75, 76, 83, 87),
}
OTHER = "Other"

# Types a car parked at the curb can't get, or that are about the car rather than the
# curb. They don't count toward a curb's typical fine (the panel's expected cost of a stay).
NOT_CURB_PARKING = frozenset(
    {"Car paperwork (stickers, plates)", "Double parking", "Commercial vehicle rules"}
)

CODE_TYPE: dict[int, str] = {code: name for name, codes in TYPES.items() for code in codes}

# Fine zones (blockstats contract): Manhattan at or below 96th St, and everywhere else.
ZONE_M96 = "M96"
ZONE_OTHER = "other"

MANHATTAN = 1
LIMIT_STREET = 96
# W 96th St's center line on the Upper West Side, from LION (Riverside Dr end to Central
# Park West end). Manhattan's grid is straight, so the line also works for E 96th St.
LINE_96 = ((-73.97497, 40.79591), (-73.96473, 40.79178))

_NUMBERED_STREET = re.compile(r"^[EW] (\d+)(?:st|nd|rd|th) St$")


def ticket_type(code: int | None) -> str:
    """The plain-word type of a violation code."""
    return CODE_TYPE.get(code, OTHER) if code is not None else OTHER


def fine(code: int | None, zone: str) -> int | None:
    """Today's fine in dollars for a violation code in a zone; None if DOF lists none."""
    pair = FINES.get(code) if code is not None else None
    if pair is None:
        return None
    return pair[0] if zone == ZONE_M96 else pair[1]


def _north_of_96th(lon: float, lat: float) -> bool:
    (x1, y1), (x2, y2) = LINE_96
    # Positive cross product: the point is left of the line when walking west to east,
    # which is north (uptown) of it.
    return (x2 - x1) * (lat - y1) - (y2 - y1) * (lon - x1) > 0


def fine_zone(boro: int, street: str | None, lon: float, lat: float) -> str:
    """ZONE_M96 or ZONE_OTHER for a block-face.

    A numbered street ("W 96th St") goes by its number. Any other street (an avenue,
    Riverside Dr, a named street) goes by which side of 96th St its midpoint (lon, lat)
    is on, so an avenue block between 96th and 97th is above.
    """
    if boro != MANHATTAN:
        return ZONE_OTHER
    m = _NUMBERED_STREET.match(street or "")
    if m:
        return ZONE_M96 if int(m.group(1)) <= LIMIT_STREET else ZONE_OTHER
    if not (math.isfinite(lon) and math.isfinite(lat)):
        return ZONE_OTHER
    return ZONE_OTHER if _north_of_96th(lon, lat) else ZONE_M96
