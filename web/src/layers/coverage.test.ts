import { describe, expect, it, vi } from "vitest";
import {
  bboxOfGeoJSON,
  boundsFromTileJSON,
  isCovered,
  isInsideBounds,
  outlineFromMetadata,
  type Outline,
  riskCoverage,
} from "./coverage";
import { PMTiles } from "pmtiles";
import type { Map as MapLibreMap } from "maplibre-gl";

const line = (coords: [number, number][]) => ({
  type: "Feature",
  properties: {},
  geometry: { type: "LineString", coordinates: coords },
});

describe("bboxOfGeoJSON", () => {
  it("spans every coordinate of every feature", () => {
    const data = {
      type: "FeatureCollection",
      features: [
        line([
          [-73.98, 40.78],
          [-73.97, 40.79],
        ]),
        {
          type: "Feature",
          properties: {},
          geometry: {
            type: "MultiLineString",
            coordinates: [
              [
                [-73.99, 40.77],
                [-73.96, 40.8],
              ],
            ],
          },
        },
      ],
    };
    expect(bboxOfGeoJSON(data)).toEqual([
      [-73.99, 40.77],
      [-73.96, 40.8],
    ]);
  });

  it("handles a bare geometry and a geometry collection", () => {
    expect(
      bboxOfGeoJSON({
        type: "GeometryCollection",
        geometries: [
          { type: "Point", coordinates: [1, 2] },
          { type: "Point", coordinates: [3, -4] },
        ],
      }),
    ).toEqual([
      [1, -4],
      [3, 2],
    ]);
  });

  it("returns null when there are no coordinates", () => {
    expect(bboxOfGeoJSON({ type: "FeatureCollection", features: [] })).toBe(
      null,
    );
    expect(bboxOfGeoJSON(null)).toBe(null);
  });
});

describe("boundsFromTileJSON", () => {
  it("converts declared bounds", () => {
    expect(boundsFromTileJSON([-74, 40.7, -73.9, 40.8])).toEqual([
      [-74, 40.7],
      [-73.9, 40.8],
    ]);
  });

  it("ignores the whole-world default and bad values", () => {
    expect(boundsFromTileJSON([-180, -85.05, 180, 85.05])).toBe(null);
    expect(boundsFromTileJSON(undefined)).toBe(null);
    expect(boundsFromTileJSON([1, 2, 3])).toBe(null);
    expect(boundsFromTileJSON([-73, 40, -74, 41])).toBe(null);
    expect(boundsFromTileJSON([NaN, 40, -73, 41])).toBe(null);
  });
});

describe("isInsideBounds", () => {
  const b: [[number, number], [number, number]] = [
    [-74, 40],
    [-73, 41],
  ];
  it("includes the edges and excludes outside points", () => {
    expect(isInsideBounds(b, -73.5, 40.5)).toBe(true);
    expect(isInsideBounds(b, -74, 41)).toBe(true);
    expect(isInsideBounds(b, -72.9, 40.5)).toBe(false);
    expect(isInsideBounds(b, -73.5, 39.9)).toBe(false);
  });
});

const square = (w: number, s: number, size: number): [number, number][] => [
  [w, s],
  [w + size, s],
  [w + size, s + size],
  [w, s + size],
  [w, s],
];

describe("outlineFromMetadata", () => {
  it("reads a MultiPolygon under the coverage key", () => {
    const coordinates = [[square(0, 0, 1)]];
    expect(
      outlineFromMetadata({
        coverage: { type: "MultiPolygon", coordinates },
      }),
    ).toEqual(coordinates);
  });

  it("returns null when it's missing, empty or another shape", () => {
    expect(outlineFromMetadata(undefined)).toBe(null);
    expect(outlineFromMetadata({ name: "x" })).toBe(null);
    expect(
      outlineFromMetadata({
        coverage: { type: "MultiPolygon", coordinates: [] },
      }),
    ).toBe(null);
    expect(outlineFromMetadata({ coverage: { type: "Polygon" } })).toBe(null);
  });
});

describe("isCovered", () => {
  const bounds: [[number, number], [number, number]] = [
    [0, 0],
    [30, 10],
  ];
  // Two areas; the first has a hole.
  const outline: Outline = [
    [square(0, 0, 10), square(4, 4, 2)],
    [square(20, 0, 10)],
  ];

  it("follows the outline and its holes, not the box", () => {
    const coverage = { bounds, outline };
    expect(isCovered(coverage, 2, 2)).toBe(true);
    expect(isCovered(coverage, 25, 5)).toBe(true);
    expect(isCovered(coverage, 5, 5)).toBe(false); // in the hole
    expect(isCovered(coverage, 15, 5)).toBe(false); // between the two areas
  });

  it("falls back to the box without an outline", () => {
    expect(isCovered({ bounds, outline: null }, 15, 5)).toBe(true);
    expect(isCovered({ bounds, outline: null }, 31, 5)).toBe(false);
  });
});

describe("riskCoverage", () => {
  const mapWith = (source: unknown) =>
    ({ getSource: () => source }) as unknown as MapLibreMap;

  it("reads a GeoJSON source's features", async () => {
    const source = {
      type: "geojson",
      getData: async () => ({
        type: "FeatureCollection",
        features: [
          line([
            [-73.98, 40.78],
            [-73.97, 40.79],
          ]),
        ],
      }),
    };
    expect(await riskCoverage(mapWith(source))).toEqual({
      bounds: [
        [-73.98, 40.78],
        [-73.97, 40.79],
      ],
      outline: null,
    });
  });

  const vector = (url: string) => ({
    type: "vector",
    url: `pmtiles://${url}`,
    bounds: [-74, 40.7, -73.9, 40.8],
  });
  const bounds = [
    [-74, 40.7],
    [-73.9, 40.8],
  ];

  it("reads a vector source's bounds and outline, the outline once", async () => {
    const coordinates = [[square(-74, 40.7, 0.05)]];
    const read = vi.spyOn(PMTiles.prototype, "getMetadata").mockResolvedValue({
      coverage: { type: "MultiPolygon", coordinates },
    });
    const map = mapWith(vector("https://example.test/a.pmtiles"));
    const expected = { bounds, outline: coordinates };
    expect(await riskCoverage(map)).toEqual(expected);
    expect(await riskCoverage(map)).toEqual(expected);
    expect(read).toHaveBeenCalledTimes(1);
    read.mockRestore();
  });

  it("keeps the bounds if the metadata can't be read, and retries", async () => {
    const read = vi
      .spyOn(PMTiles.prototype, "getMetadata")
      .mockRejectedValue(new Error("offline"));
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const map = mapWith(vector("https://example.test/b.pmtiles"));
    expect(await riskCoverage(map)).toEqual({ bounds, outline: null });
    expect(await riskCoverage(map)).toEqual({ bounds, outline: null });
    expect(read).toHaveBeenCalledTimes(2);
    read.mockRestore();
    spy.mockRestore();
  });

  it("returns null without a source or when reading fails", async () => {
    expect(await riskCoverage(mapWith(undefined))).toBe(null);
    const failing = {
      type: "geojson",
      getData: async () => {
        throw new Error("not loaded");
      },
    };
    const spy = console.error;
    console.error = () => {};
    try {
      expect(await riskCoverage(mapWith(failing))).toBe(null);
    } finally {
      console.error = spy;
    }
  });
});
