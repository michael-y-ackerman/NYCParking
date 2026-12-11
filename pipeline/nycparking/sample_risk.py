"""Generate FAKE risk data in the risk-output format (see schema.py), for building the web
app before the real model exists. The numbers are made up; the block-faces are real.

Usage (from pipeline/):
    .venv/Scripts/python -m nycparking.sample_risk

Reads the real UWS block-faces (data/processed/blockfaces/blockfaces.geojson, built by
`python -m nycparking.blockfaces`) and writes web/public/sample/risk-sample.geojson: those
curb lines with made-up hourly risk.
"""

import json
import random

from nycparking import blockfaces, config, schema

BLOCKFACES_FILE = blockfaces.OUT_DIR / "blockfaces.geojson"
OUT_FILE = config.REPO_ROOT / "web" / "public" / "sample" / "risk-sample.geojson"

# Commercial avenues get more enforcement than residential side streets.
BUSY_STREETS = ("Ave", "Broadway", "Central Park West", "Columbus Circle")


def _hourly_risk(rng: random.Random, busy: float, cleaning: tuple[int, int] | None) -> list[float]:
    """Made-up hourly visit probabilities with a believable daily and weekly shape."""
    values = []
    for h in range(schema.HOURS_PER_WEEK):
        day, hour = divmod(h, 24)
        if 8 <= hour < 19:
            base = 0.04 + 0.4 * busy
        elif 19 <= hour < 23:
            base = 0.02 + 0.15 * busy
        else:
            base = 0.01
        if day == 6:  # Sunday: meters free, lighter enforcement
            base *= 0.35
        if cleaning and day == cleaning[0] and cleaning[1] <= hour < cleaning[1] + 2:
            base = 0.8  # street cleaning window
        values.append(round(min(0.97, max(0.0, base * rng.uniform(0.7, 1.3))), 3))
    return values


def build(source: dict, seed: int = 7) -> dict:
    """Fake risk for every block-face in `source` (block-face GeoJSON, contract 3)."""
    rng = random.Random(seed)
    features = []
    for bf in source["features"]:
        p = bf["properties"]
        if any(s in p["street"] for s in BUSY_STREETS):
            busy, cleaning = rng.uniform(0.4, 1.0), None
        else:
            busy = rng.uniform(0.0, 0.4)
            cleaning = (rng.choice([0, 1, 2, 3, 4]), rng.choice([8, 9, 11]))
        props = {
            "id": p["blockface_id"],
            "street": p["street"],
            "from_street": p["from_street"],
            "to_street": p["to_street"],
            "side": p["side"],
            "conf": rng.choices([0, 1, 2], weights=[1, 3, 4])[0],
        }
        risk = _hourly_risk(rng, busy, cleaning)
        props.update({f"h{i}": v for i, v in enumerate(risk)})
        features.append({"type": "Feature", "geometry": bf["geometry"], "properties": props})
    return {"type": "FeatureCollection", "features": features}


def main() -> None:
    data = build(json.loads(BLOCKFACES_FILE.read_text(encoding="utf-8")))
    OUT_FILE.parent.mkdir(parents=True, exist_ok=True)
    OUT_FILE.write_text(json.dumps(data, separators=(",", ":")))
    print(f"wrote {len(data['features'])} fake-risk block-faces to {OUT_FILE}")


if __name__ == "__main__":
    main()
