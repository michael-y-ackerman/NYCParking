"""Publish gate: decide whether freshly built map files may replace the live ones (H2).

Usage (from pipeline/; the build-tiles workflow runs both):
    python -m nycparking.publish summary                     # writes data/tiles/build.json
    python -m nycparking.publish check new.json [live.json]  # exit code 1 if it looks wrong

`summary` describes a build in a few numbers: curbs per map file, and per borough how many
curbs have enough tickets for a medium or high confidence, and the average hourly risk.
build.json is published next to the map files, so the next build is compared with the one
that is live. The first build has nothing to compare with and only has to look citywide.
"""

import argparse
import json
import sys
from collections import defaultdict
from pathlib import Path

import duckdb

from nycparking import config, model, schema, tiles

SUMMARY_FILE = config.TILES_DIR / "build.json"
MAP_FILES = {
    "risk": schema.RISK_SOURCE_LAYER,
    "blockstats": schema.BLOCKSTATS_SOURCE_LAYER,
    "curb": schema.CURB_LINES_LAYER,
}
MIN_CURBS = 150_000  # citywide there are about 183,000
BOROUGHS = ("1", "2", "3", "4", "5")
# Share of each borough's curbs with medium or high confidence. Low on purpose: Staten
# Island, which gets few tickets, had 1.7% in the first citywide build (Manhattan 70%).
MIN_CONFIDENT = 0.005
# Against the live build: a number may fall to this share of it, and the average risk may
# move by this factor either way.
MIN_SHARE_OF_LIVE = 0.9
MAX_RISK_CHANGE = 1.3


def feature_count(pmtiles_path: Path, layer: str) -> int:
    """How many features tippecanoe put in a layer (from the file's metadata)."""
    layers = tiles.read_header(pmtiles_path)["metadata"].get("tilestats", {}).get("layers", [])
    return next((s["count"] for s in layers if s.get("layer") == layer), 0)


def summarize(risk: dict, boro_of: dict[str, int], curbs: dict[str, int], years: list[int]) -> dict:
    """The build's summary. risk: the model's GeoJSON; curbs: features per map file."""
    total: dict[str, int] = defaultdict(int)
    confident: dict[str, int] = defaultdict(int)
    levels: dict[str, float] = defaultdict(float)
    for f in risk["features"]:
        p = f["properties"]
        boro = str(boro_of[p["id"]])
        total[boro] += 1
        confident[boro] += p["conf"] >= 1
        hourly = schema.unpack_hourly(p["h"])
        levels[boro] += sum(hourly) / len(hourly)
    return {
        "years": years,
        "curbs": curbs,
        "boroughs": {
            b: {
                "curbs": total[b],
                "confident": round(confident[b] / total[b], 4),
                "mean_risk": round(levels[b] / total[b], 5),
            }
            for b in sorted(total)
        },
    }


def problems(new: dict, live: dict | None) -> list[str]:
    """Why `new` shouldn't be published; empty if it looks fine."""
    out = []
    for name in MAP_FILES:
        n = new["curbs"].get(name, 0)
        if n < MIN_CURBS:
            out.append(f"{name}: only {n:,} curbs, expected at least {MIN_CURBS:,}")
        old = live["curbs"].get(name, 0) if live else 0
        if n < MIN_SHARE_OF_LIVE * old:
            out.append(f"{name}: {n:,} curbs, the live file has {old:,}")
    for b in BOROUGHS:
        area = new["boroughs"].get(b)
        if not area:
            out.append(f"borough {b}: no curbs")
            continue
        if area["confident"] < MIN_CONFIDENT:
            out.append(f"borough {b}: only {area['confident']:.1%} of curbs have enough tickets")
        old_area = live["boroughs"].get(b) if live else None
        if not old_area:
            continue
        if area["confident"] < MIN_SHARE_OF_LIVE * old_area["confident"]:
            out.append(
                f"borough {b}: {area['confident']:.1%} of curbs have enough tickets, "
                f"live {old_area['confident']:.1%}"
            )
        ratio = area["mean_risk"] / old_area["mean_risk"]
        if not 1 / MAX_RISK_CHANGE <= ratio <= MAX_RISK_CHANGE:
            out.append(f"borough {b}: average risk is {ratio:.2f} times the live one")
    return out


def write_summary() -> dict:
    blockfaces = model.BLOCKFACES_PARQUET.as_posix()
    boro_of = dict(
        duckdb.sql(f"select blockface_id, boro from read_parquet('{blockfaces}')").fetchall()
    )
    risk = json.loads(model.OUT_FILE.read_text(encoding="utf-8"))
    curbs = {
        name: feature_count(config.TILES_DIR / f"{name}.pmtiles", layer)
        for name, layer in MAP_FILES.items()
    }
    summary = summarize(risk, boro_of, curbs, model.available_years())
    SUMMARY_FILE.write_bytes((json.dumps(summary, indent=1) + "\n").encode())
    return summary


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("summary", help="describe the build in data/tiles")
    check = commands.add_parser("check", help="compare a build with the live one")
    check.add_argument("new", type=Path)
    check.add_argument("live", type=Path, nargs="?")
    args = parser.parse_args(argv)
    if args.command == "summary":
        print(json.dumps(write_summary(), indent=1))
        return
    live = json.loads(args.live.read_text()) if args.live and args.live.exists() else None
    found = problems(json.loads(args.new.read_text()), live)
    if found:
        sys.exit("Not publishing, this build looks wrong:\n  " + "\n  ".join(found))
    print("looks fine" + ("" if live else " (nothing live to compare with)"))


if __name__ == "__main__":
    main()
