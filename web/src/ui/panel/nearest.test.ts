import { describe, expect, it } from "vitest";
import {
  closestPoint,
  distanceToLineMeters,
  metersPerPixel,
  nearestFeature,
} from "./nearest";

// A point on the UWS and lines a known distance away.
const LNG = -73.975;
const LAT = 40.787;
const M_PER_DEG_LAT = 110_540;
const north = (m: number) => LAT + m / M_PER_DEG_LAT;

const line = (id: string, coords: [number, number][]) => ({
  id,
  geometry: { type: "LineString", coordinates: coords },
});

describe("distanceToLineMeters", () => {
  it("measures to the middle of a segment", () => {
    const d = distanceToLineMeters(LNG, LAT, [
      [LNG - 0.001, north(20)],
      [LNG + 0.001, north(20)],
    ]);
    expect(d).toBeCloseTo(20, 1);
  });

  it("measures to the nearest end past the segment", () => {
    const d = distanceToLineMeters(LNG, LAT, [
      [LNG, north(30)],
      [LNG, north(50)],
    ]);
    expect(d).toBeCloseTo(30, 1);
  });

  it("handles single points and empty lines", () => {
    expect(distanceToLineMeters(LNG, LAT, [[LNG, north(5)]])).toBeCloseTo(5, 1);
    expect(distanceToLineMeters(LNG, LAT, [])).toBe(Infinity);
  });
});

describe("nearestFeature", () => {
  const near = line("near", [
    [LNG - 0.001, north(10)],
    [LNG + 0.001, north(10)],
  ]);
  const far = line("far", [
    [LNG - 0.001, north(-25)],
    [LNG + 0.001, north(-25)],
  ]);

  it("picks the closest line (e.g. the near curb, not the far one)", () => {
    const result = nearestFeature([far, near], LNG, LAT);
    expect(result?.feature.id).toBe("near");
    expect(result?.meters).toBeCloseTo(10, 1);
  });

  it("returns null when nothing is within the limit", () => {
    expect(nearestFeature([far, near], LNG, LAT, 5)).toBeNull();
    expect(nearestFeature([], LNG, LAT)).toBeNull();
  });

  it("reads MultiLineStrings and ignores other geometry", () => {
    const multi = {
      id: "multi",
      geometry: {
        type: "MultiLineString",
        coordinates: [
          [
            [LNG, north(100)],
            [LNG, north(200)],
          ],
          [
            [LNG - 0.001, north(3)],
            [LNG + 0.001, north(3)],
          ],
        ],
      },
    };
    const point = {
      id: "pt",
      geometry: { type: "Point", coordinates: [LNG, LAT] },
    };
    expect(nearestFeature([point, near, multi], LNG, LAT)?.feature.id).toBe(
      "multi",
    );
  });

  it("skips malformed coordinates", () => {
    const junk = {
      id: "junk",
      geometry: { type: "LineString", coordinates: "x" },
    };
    expect(nearestFeature([junk, near], LNG, LAT)?.feature.id).toBe("near");
  });
});

describe("metersPerPixel", () => {
  it("is about 0.45 m per pixel at MapLibre zoom 17 in Manhattan", () => {
    expect(metersPerPixel(LAT, 17)).toBeCloseTo(0.45, 2);
  });

  it("halves with each zoom level", () => {
    expect(metersPerPixel(LAT, 16) / metersPerPixel(LAT, 17)).toBeCloseTo(2);
  });
});

describe("closestPoint", () => {
  const line = {
    geometry: {
      type: "LineString",
      coordinates: [
        [-73.98, 40.78],
        [-73.97, 40.78],
      ],
    },
  };

  it("drops the point straight onto the line", () => {
    const p = closestPoint(line, -73.975, 40.7801);
    expect(p?.[0]).toBeCloseTo(-73.975, 6);
    expect(p?.[1]).toBeCloseTo(40.78, 6);
  });

  it("clamps to the line's ends", () => {
    expect(closestPoint(line, -73.9, 40.78)).toEqual([-73.97, 40.78]);
  });

  it("is null without lines", () => {
    expect(closestPoint({ geometry: { type: "Point" } }, 0, 0)).toBeNull();
  });
});
