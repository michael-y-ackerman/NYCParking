import { describe, expect, it } from "vitest";
import { nearestPreferringStreet, normalizeStreet, sameStreet } from "./street";

describe("normalizeStreet", () => {
  it("reduces GeoSearch and block-face spellings to one form", () => {
    expect(normalizeStreet("WEST 79 STREET")).toBe("W 79 ST");
    expect(normalizeStreet("W 79th St")).toBe("W 79 ST");
    expect(normalizeStreet("AMSTERDAM AVENUE")).toBe("AMSTERDAM AVE");
    expect(normalizeStreet("Cathedral Pkwy")).toBe("CATHEDRAL PKWY");
    expect(normalizeStreet("  ")).toBe("");
  });
});

describe("sameStreet", () => {
  it.each([
    ["WEST 79 STREET", "W 79th St"],
    ["WEST 101 STREET", "W 101st St"],
    ["WEST 102 STREET", "W 102nd St"],
    ["AMSTERDAM AVENUE", "Amsterdam Ave"],
    ["CENTRAL PARK WEST", "Central Park West"],
    ["RIVERSIDE DRIVE", "Riverside Dr"],
    ["CATHEDRAL PARKWAY", "Cathedral Pkwy"],
    ["BROADWAY", "Broadway"],
    ["SAINT NICHOLAS AVENUE", "St. Nicholas Ave"],
  ])("%s = %s", (a, b) => {
    expect(sameStreet(a, b)).toBe(true);
  });

  it.each([
    ["WEST 79 STREET", "W 78th St"],
    ["WEST 79 STREET", "E 79th St"],
    ["WEST END AVENUE", "W 79th St"],
    ["", ""],
  ])("%s != %s", (a, b) => {
    expect(sameStreet(a, b)).toBe(false);
  });
});

describe("nearestPreferringStreet", () => {
  const LNG = -73.975;
  const LAT = 40.787;
  const north = (m: number) => LAT + m / 110_540;
  const east = (m: number) =>
    LNG + m / (111_320 * Math.cos((LAT * Math.PI) / 180));
  const face = (street: string, coords: [number, number][]) => ({
    street,
    properties: { street },
    geometry: { type: "LineString", coordinates: coords },
  });

  // A corner: the avenue's curb runs north-south 8 m east of the point, the street's curb
  // runs east-west 25 m north of it.
  const avenue = face("Amsterdam Ave", [
    [east(8), north(-100)],
    [east(8), north(100)],
  ]);
  const street = face("W 79th St", [
    [east(-100), north(25)],
    [east(100), north(25)],
  ]);
  const features = [avenue, street];

  it("prefers the searched street over a closer cross street", () => {
    const r = nearestPreferringStreet(
      features,
      LNG,
      LAT,
      "WEST 79 STREET",
      60,
      90,
    );
    expect(r?.feature.street).toBe("W 79th St");
    expect(r?.meters).toBeCloseTo(25, 0);
  });

  it("takes the nearest of any street without a street name", () => {
    const r = nearestPreferringStreet(features, LNG, LAT, undefined, 60, 90);
    expect(r?.feature.street).toBe("Amsterdam Ave");
  });

  it("falls back to the nearest when the street isn't close enough", () => {
    expect(
      nearestPreferringStreet(features, LNG, LAT, "WEST 79 STREET", 60, 20)
        ?.feature.street,
    ).toBe("Amsterdam Ave");
    expect(
      nearestPreferringStreet(features, LNG, LAT, "WEST 80 STREET", 60, 90)
        ?.feature.street,
    ).toBe("Amsterdam Ave");
  });

  it("uses the larger radius for the searched street", () => {
    const farStreet = face("W 79th St", [
      [east(-100), north(75)],
      [east(100), north(75)],
    ]);
    expect(
      nearestPreferringStreet([farStreet], LNG, LAT, "WEST 79 STREET", 60, 90)
        ?.feature.street,
    ).toBe("W 79th St");
    expect(
      nearestPreferringStreet([farStreet], LNG, LAT, undefined, 60, 90),
    ).toBeNull();
  });

  it("ignores features without a street name", () => {
    const unnamed = { geometry: avenue.geometry, properties: null };
    expect(
      nearestPreferringStreet([unnamed], LNG, LAT, "AMSTERDAM AVENUE", 60, 90)
        ?.meters,
    ).toBeCloseTo(8, 0);
  });
});
