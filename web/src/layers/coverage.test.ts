import { describe, expect, it } from "vitest";
import {
  bboxOfGeoJSON,
  boundsFromTileJSON,
  isInsideBounds,
  riskCoverage,
} from "./coverage";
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
    expect(await riskCoverage(mapWith(source))).toEqual([
      [-73.98, 40.78],
      [-73.97, 40.79],
    ]);
  });

  it("reads a vector source's declared bounds", async () => {
    const source = { type: "vector", bounds: [-74, 40.7, -73.9, 40.8] };
    expect(await riskCoverage(mapWith(source))).toEqual([
      [-74, 40.7],
      [-73.9, 40.8],
    ]);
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
