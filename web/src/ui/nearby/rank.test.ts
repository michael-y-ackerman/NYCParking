import { describe, expect, it } from "vitest";
import { packHourly, type BlockFaceProps } from "../../risk";
import {
  boundsAround,
  MAX_RESULTS,
  midpointOf,
  radiusMetersFor,
  rankNearby,
  walkMinutesFor,
  type RiskFeature,
} from "./rank";

const LNG = -73.9754;
const LAT = 40.787;
/** Degrees of longitude per meter at LAT. */
const PER_M_LNG = 1 / (111_320 * Math.cos((LAT * Math.PI) / 180));
const PER_M_LAT = 1 / 110_540;

/** A short north-south curb `east` meters east of the origin, with risk `p` every hour. */
function curb(id: string, east: number, p: number, conf = 2): RiskFeature {
  const props: Record<string, unknown> = {
    id,
    street: `Street ${id}`,
    from_street: null,
    to_street: null,
    side: "E",
    conf,
    h: packHourly(Array(168).fill(p)),
  };
  const x = LNG + east * PER_M_LNG;
  return {
    type: "Feature",
    geometry: {
      type: "LineString",
      coordinates: [
        [x, LAT - 20 * PER_M_LAT],
        [x, LAT + 20 * PER_M_LAT],
      ],
    },
    properties: props as unknown as BlockFaceProps,
  } as RiskFeature;
}

const ids = (spots: { id: string }[]) => spots.map((s) => s.id);

describe("walking time", () => {
  it("rounds up and never says 0 minutes", () => {
    expect(walkMinutesFor(0)).toBe(1);
    // 80 m a minute along streets, 1.3 x the straight line.
    expect(walkMinutesFor(80 / 1.3)).toBe(1);
    expect(walkMinutesFor(81 / 1.3)).toBe(2);
    expect(walkMinutesFor(radiusMetersFor(5))).toBe(5);
  });

  it("radius is the inverse of walking time", () => {
    expect(radiusMetersFor(10)).toBeCloseTo(800 / 1.3);
  });

  it("boundsAround spans the radius on each side", () => {
    const [[w, s], [e, n]] = boundsAround(LNG, LAT, 100);
    expect((e - LNG) / PER_M_LNG).toBeCloseTo(100);
    expect((LNG - w) / PER_M_LNG).toBeCloseTo(100);
    expect((n - LAT) / PER_M_LAT).toBeCloseTo(100);
    expect((LAT - s) / PER_M_LAT).toBeCloseTo(100);
  });
});

describe("midpointOf", () => {
  it("finds the point halfway along a bent line", () => {
    const [x, y] = midpointOf([
      [0, 0],
      [0, 1],
      [0, 3],
    ]);
    expect(x).toBeCloseTo(0);
    expect(y).toBeCloseTo(1.5);
  });

  it("handles a single point", () => {
    expect(midpointOf([[1, 2]])).toEqual([1, 2]);
  });
});

describe("rankNearby", () => {
  it("puts the lowest risk first and leaves out curbs too far to walk", () => {
    const features = [
      curb("a", 50, 0.3),
      curb("b", 100, 0.05),
      curb("c", 150, 0.1),
      curb("far", 1000, 0.0),
    ];
    const spots = rankNearby(features, LNG, LAT, 5, 0, 1);
    expect(ids(spots)).toEqual(["b", "c", "a"]);
    expect(spots[0].risk).toBeCloseTo(0.05);
    expect(spots[0].walkMinutes).toBe(walkMinutesFor(100));
  });

  it("breaks near-ties (same whole percent) by the shorter walk", () => {
    const features = [curb("far", 200, 0.101), curb("near", 60, 0.104)];
    expect(ids(rankNearby(features, LNG, LAT, 10, 0, 1))).toEqual([
      "near",
      "far",
    ]);
  });

  it("uses the whole stay, not just the first hour", () => {
    const calmThenBusy = curb("x", 50, 0);
    const calm = calmThenBusy.properties as BlockFaceProps;
    calm.h = packHourly([0, 0.9, ...Array(166).fill(0)]);
    const steady = curb("y", 100, 0.1);
    expect(ids(rankNearby([calmThenBusy, steady], LNG, LAT, 5, 0, 1))).toEqual([
      "x",
      "y",
    ]);
    expect(ids(rankNearby([calmThenBusy, steady], LNG, LAT, 5, 0, 2))).toEqual([
      "y",
      "x",
    ]);
  });

  it("counts a block-face cut across tiles once, at its closest piece", () => {
    const whole = curb("a", 200, 0.2);
    const piece = curb("a", 40, 0.2);
    const spots = rankNearby([whole, piece], LNG, LAT, 10, 0, 1);
    expect(ids(spots)).toEqual(["a"]);
    expect(spots[0].meters).toBeCloseTo(40, 0);
  });

  it("leaves out the user's own spot and caps the list", () => {
    const features = Array.from({ length: 10 }, (_, i) =>
      curb(`s${i}`, 20 + i * 10, 0.01 * i),
    );
    const spots = rankNearby(features, LNG, LAT, 10, 0, 1, "s0");
    expect(spots).toHaveLength(MAX_RESULTS);
    expect(spots[0].id).toBe("s1");
  });

  it("puts each spot's label in the middle of its line", () => {
    const [spot] = rankNearby([curb("a", 50, 0.1)], LNG, LAT, 5, 0, 1);
    expect(spot.labelAt[0]).toBeCloseTo(LNG + 50 * PER_M_LNG);
    expect(spot.labelAt[1]).toBeCloseTo(LAT);
  });

  it("skips features without an id or line geometry", () => {
    const noId = curb("a", 50, 0.1);
    noId.properties = { street: "x" };
    const point = {
      geometry: { type: "Point", coordinates: [LNG, LAT] },
      properties: { id: "p" },
    } as RiskFeature;
    expect(rankNearby([noId, point], LNG, LAT, 5, 0, 1)).toEqual([]);
  });
});
