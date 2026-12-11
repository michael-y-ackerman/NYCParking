"""Generate FAKE risk data in the risk-output format (see schema.py), for building the web
app before the real model exists. The numbers are made up; only the shape is real.

Usage (from pipeline/):
    .venv/Scripts/python -m nycparking.sample_risk

Writes web/public/sample/risk-sample.geojson: block-faces on an approximate Upper West Side
street grid (Central Park West to West End Ave, W 72nd to W 86th St).
"""

import json
import math
import random

from nycparking import config, schema

OUT_FILE = config.REPO_ROOT / "web" / "public" / "sample" / "risk-sample.geojson"

# Approximate grid: Manhattan's avenues run about 29 degrees east of true north.
ANCHOR = (-73.97634, 40.77619)  # Central Park West & W 72nd St
GRID_BEARING = math.radians(29)
STREET_SPACING_M = 80  # one numbered street to the next
AVENUE_SPACING_M = 270  # one avenue to the next, going west
CURB_OFFSET_M = 7  # how far each side's line sits from the street center

AVENUES = ["Central Park West", "Columbus Ave", "Amsterdam Ave", "West End Ave"]
STREETS = list(range(72, 87))


def _ordinal(n: int) -> str:
    suffix = "th" if 11 <= n % 100 <= 13 else {1: "st", 2: "nd", 3: "rd"}.get(n % 10, "th")
    return f"W {n}{suffix} St"


def _to_lonlat(x_m: float, y_m: float) -> list[float]:
    """Grid meters (x = east along streets, y = north along avenues) to lon/lat."""
    east = x_m * math.cos(GRID_BEARING) + y_m * math.sin(GRID_BEARING)
    north = -x_m * math.sin(GRID_BEARING) + y_m * math.cos(GRID_BEARING)
    lat = ANCHOR[1] + north / 111_320
    lon = ANCHOR[0] + east / (111_320 * math.cos(math.radians(ANCHOR[1])))
    return [round(lon, 6), round(lat, 6)]


def _hourly_risk(rng: random.Random, busy: float, cleaning: tuple[int, int] | None) -> list[float]:
    """Made-up hourly visit probabilities with a believable daily and weekly shape."""
    values = []
    for h in range(schema.HOURS_PER_WEEK):
        day, hour = divmod(h, 24)
        if 8 <= hour < 19:
            base = 0.25 + 0.35 * busy
        elif 19 <= hour < 23:
            base = 0.10 + 0.15 * busy
        else:
            base = 0.02
        if day == 6:  # Sunday: meters free, lighter enforcement
            base *= 0.35
        if cleaning and day == cleaning[0] and cleaning[1] <= hour < cleaning[1] + 2:
            base = 0.85  # street cleaning window
        values.append(round(min(0.97, max(0.0, base * rng.uniform(0.7, 1.3))), 3))
    return values


def _feature(fid, coords, street, from_st, to_st, side, conf, risk) -> dict:
    props = {
        "id": fid,
        "street": street,
        "from_street": from_st,
        "to_street": to_st,
        "side": side,
        "conf": conf,
    }
    props.update({f"h{i}": v for i, v in enumerate(risk)})
    return {
        "type": "Feature",
        "geometry": {"type": "LineString", "coordinates": coords},
        "properties": props,
    }


def build(seed: int = 7) -> dict:
    rng = random.Random(seed)
    features = []

    # Avenue block-faces: between consecutive streets, east and west curbs.
    for a, avenue in enumerate(AVENUES):
        x = -a * AVENUE_SPACING_M
        for s0, s1 in zip(STREETS, STREETS[1:], strict=False):
            y0 = (s0 - 72) * STREET_SPACING_M
            y1 = (s1 - 72) * STREET_SPACING_M
            for side, dx in (("E", CURB_OFFSET_M), ("W", -CURB_OFFSET_M)):
                if a == 0 and side == "E":
                    continue  # that curb faces Central Park
                coords = [_to_lonlat(x + dx, y0 + 6), _to_lonlat(x + dx, y1 - 6)]
                busy = rng.uniform(0.5, 1.0)  # avenues: commercial, busier
                features.append(
                    _feature(
                        f"sample-av{a}-{s0}-{side}",
                        coords,
                        avenue,
                        _ordinal(s0),
                        _ordinal(s1),
                        side,
                        rng.choices([0, 1, 2], weights=[1, 3, 4])[0],
                        _hourly_risk(rng, busy, None),
                    )
                )

    # Side-street block-faces: between consecutive avenues, north and south curbs.
    for s in STREETS:
        y = (s - 72) * STREET_SPACING_M
        for a in range(len(AVENUES) - 1):
            x0 = -a * AVENUE_SPACING_M
            x1 = -(a + 1) * AVENUE_SPACING_M
            for side, dy in (("N", CURB_OFFSET_M), ("S", -CURB_OFFSET_M)):
                coords = [_to_lonlat(x0 - 8, y + dy), _to_lonlat(x1 + 8, y + dy)]
                busy = rng.uniform(0.0, 0.6)  # residential, quieter
                cleaning = (rng.choice([0, 1, 2, 3, 4]), rng.choice([8, 9, 11]))
                features.append(
                    _feature(
                        f"sample-st{s}-{a}-{side}",
                        coords,
                        _ordinal(s),
                        AVENUES[a],
                        AVENUES[a + 1],
                        side,
                        rng.choices([0, 1, 2], weights=[2, 3, 2])[0],
                        _hourly_risk(rng, busy, cleaning),
                    )
                )

    return {"type": "FeatureCollection", "features": features}


def main() -> None:
    data = build()
    OUT_FILE.parent.mkdir(parents=True, exist_ok=True)
    OUT_FILE.write_text(json.dumps(data, separators=(",", ":")))
    print(f"wrote {len(data['features'])} fake block-faces to {OUT_FILE}")


if __name__ == "__main__":
    main()
