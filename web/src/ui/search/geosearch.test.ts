import { describe, expect, it, vi } from "vitest";
import {
  GEOSEARCH_URL,
  parseResults,
  searchAddresses,
  streetOf,
  titleCase,
} from "./geosearch";

// Trimmed from a real response for "200 W 86".
const feature = (
  name: string,
  lng: number,
  lat: number,
  borough = "Manhattan",
) => ({
  type: "Feature",
  geometry: { type: "Point", coordinates: [lng, lat] },
  properties: { name, borough, label: `${name}, New York, NY, USA` },
});

describe("titleCase", () => {
  it("turns all-caps addresses into readable ones", () => {
    expect(titleCase("200 WEST 86 STREET")).toBe("200 West 86 Street");
    expect(titleCase("2 WEST 86TH ST")).toBe("2 West 86th St");
  });
});

describe("streetOf", () => {
  it("prefers GeoSearch's own street", () => {
    expect(streetOf({ name: "ZABAR'S", street: "BROADWAY" })).toBe("BROADWAY");
  });

  it("strips the house number from the name", () => {
    expect(streetOf({ name: "200 WEST 86 STREET" })).toBe("WEST 86 STREET");
    expect(streetOf({ name: "12-34 31 AVENUE" })).toBe("31 AVENUE");
    expect(streetOf({ name: "15A WEST 70 STREET" })).toBe("WEST 70 STREET");
  });

  it("is undefined for places that aren't addresses", () => {
    expect(streetOf({ name: "CENTRAL PARK" })).toBeUndefined();
    expect(streetOf({})).toBeUndefined();
  });
});

describe("parseResults", () => {
  it("returns label and point for each feature", () => {
    const json = {
      features: [feature("200 WEST 86 STREET", -73.975586, 40.787676)],
    };
    expect(parseResults(json)).toEqual([
      {
        label: "200 West 86 Street, Manhattan",
        lng: -73.975586,
        lat: 40.787676,
        street: "WEST 86 STREET",
      },
    ]);
  });

  it("skips features without a point or name, and duplicates", () => {
    const json = {
      features: [
        {
          geometry: { type: "Polygon", coordinates: [] },
          properties: { name: "X" },
        },
        {
          geometry: { type: "Point", coordinates: [-73.9, 40.7] },
          properties: {},
        },
        {
          geometry: { type: "Point", coordinates: ["a", "b"] },
          properties: { name: "Y" },
        },
        feature("1 MAIN ST", -73.9, 40.7, "Queens"),
        feature("1 MAIN ST", -73.9, 40.7, "Queens"),
      ],
    };
    expect(parseResults(json)).toEqual([
      { label: "1 Main St, Queens", lng: -73.9, lat: 40.7, street: "MAIN ST" },
    ]);
  });

  it("falls back to the label when name is missing", () => {
    const json = {
      features: [
        {
          geometry: { type: "Point", coordinates: [-73.9, 40.7] },
          properties: { label: "CENTRAL PARK, New York, NY, USA" },
        },
      ],
    };
    expect(parseResults(json)[0].label).toBe("Central Park");
  });

  it("caps the number of results", () => {
    const json = {
      features: Array.from({ length: 10 }, (_, i) =>
        feature(`${i} BROADWAY`, -73.9, 40.7),
      ),
    };
    expect(parseResults(json, 3)).toHaveLength(3);
  });

  it("handles junk responses", () => {
    expect(parseResults(null)).toEqual([]);
    expect(parseResults({})).toEqual([]);
    expect(parseResults({ features: "nope" })).toEqual([]);
  });
});

describe("searchAddresses", () => {
  const ok = (body: unknown) =>
    vi.fn().mockResolvedValue({ ok: true, json: async () => body } as Response);

  it("doesn't call the API for short queries", async () => {
    const fetchFn = ok({ features: [] });
    expect(await searchAddresses("  2 ", undefined, fetchFn)).toEqual([]);
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("encodes the query", async () => {
    const fetchFn = ok({ features: [] });
    await searchAddresses(" 200 W 86 St & B'way ", undefined, fetchFn);
    expect(fetchFn).toHaveBeenCalledWith(
      `${GEOSEARCH_URL}?text=200%20W%2086%20St%20%26%20B'way`,
      expect.anything(),
    );
  });

  it("throws on server errors", async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValue({ ok: false, status: 503 } as Response);
    await expect(
      searchAddresses("200 W 86", undefined, fetchFn),
    ).rejects.toThrow("503");
  });
});
