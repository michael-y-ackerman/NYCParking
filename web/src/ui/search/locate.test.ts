import { describe, expect, it } from "vitest";
import {
  isInside,
  LocateError,
  locateErrorMessage,
  locateUser,
  type Bounds,
} from "./locate";

const NYC: Bounds = [
  [-74.2591, 40.4774],
  [-73.7004, 40.9176],
];

const fakeGeo = (
  outcome: { coords: Partial<GeolocationCoordinates> } | { code: number },
): Geolocation =>
  ({
    getCurrentPosition: (
      ok: PositionCallback,
      fail?: PositionErrorCallback | null,
    ) => {
      if ("code" in outcome) fail?.(outcome as GeolocationPositionError);
      else ok(outcome as GeolocationPosition);
    },
  }) as Geolocation;

describe("isInside", () => {
  it("accepts the Upper West Side and rejects places outside NYC", () => {
    expect(isInside(NYC, -73.9754, 40.787)).toBe(true);
    expect(isInside(NYC, -74.4, 40.7)).toBe(false); // New Jersey, west of the box
    expect(isInside(NYC, -73.97, 41.2)).toBe(false); // north
  });
});

describe("locateUser", () => {
  it("resolves with the position", async () => {
    const geo = fakeGeo({
      coords: { longitude: -73.97, latitude: 40.78, accuracy: 12 },
    });
    await expect(locateUser(geo)).resolves.toEqual({
      lng: -73.97,
      lat: 40.78,
      accuracy: 12,
    });
  });

  it("rejects with a readable message when permission is denied", async () => {
    const result = locateUser(fakeGeo({ code: 1 }));
    await expect(result).rejects.toBeInstanceOf(LocateError);
    await expect(result).rejects.toThrow("blocked");
  });

  it("rejects when the browser has no geolocation", async () => {
    await expect(locateUser(null)).rejects.toBeInstanceOf(LocateError);
  });
});

describe("locateErrorMessage", () => {
  it("has a message for every code", () => {
    for (const code of [0, 1, 2, 3, 99]) {
      expect(locateErrorMessage(code)).toMatch(/\w/);
    }
    expect(locateErrorMessage(3)).toContain("too long");
  });
});
