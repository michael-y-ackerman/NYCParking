import { describe, expect, it } from "vitest";
import maskText from "../../public/nyc-mask.geojson?raw";

type Ring = [number, number][];

const mask = JSON.parse(maskText) as {
  features: { geometry: { type: string; coordinates: Ring[] } }[];
};
const [outer, ...holes] = mask.features[0].geometry.coordinates;

/** Even-odd point in ring. */
function inRing(ring: Ring, [x, y]: [number, number]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

/** True where the mask paints, i.e. outside the city. */
const masked = (p: [number, number]) =>
  inRing(outer, p) && !holes.some((h) => inRing(h, p));

describe("NYC mask", () => {
  it("is one polygon with the city cut out", () => {
    expect(mask.features).toHaveLength(1);
    expect(mask.features[0].geometry.type).toBe("Polygon");
    expect(holes.length).toBeGreaterThanOrEqual(1);
    for (const ring of [outer, ...holes]) {
      expect(ring[0]).toEqual(ring[ring.length - 1]);
    }
  });

  it.each([
    ["Upper West Side", [-73.9754, 40.787]],
    ["Downtown Brooklyn", [-73.99, 40.693]],
    ["Flushing", [-73.83, 40.758]],
    ["St. George, Staten Island", [-74.077, 40.643]],
    ["The Bronx", [-73.9, 40.85]],
  ] as [string, [number, number]][])("leaves %s clear", (_, point) => {
    expect(masked(point)).toBe(false);
  });

  it.each([
    ["Jersey City", [-74.07, 40.72]],
    ["Hoboken", [-74.032, 40.745]],
    ["Yonkers", [-73.89, 40.94]],
    ["Nassau County", [-73.68, 40.72]],
  ] as [string, [number, number]][])("fades %s", (_, point) => {
    expect(masked(point)).toBe(true);
  });
});
