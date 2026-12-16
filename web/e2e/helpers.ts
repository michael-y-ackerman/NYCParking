// Shared helpers for the browser smoke tests.

import { expect, type Page } from "@playwright/test";

/** The view main.ts opens on (keep in sync with START_CENTER and the starting zoom there). */
export const START_VIEW = { lng: -73.9754, lat: 40.787, zoom: 14.5 };

/**
 * A fixed moment for "now": Tuesday 2026-12-08, 10:00 AM in New York. Fixing the clock
 * makes "Now", "Later" defaults and risk numbers the same on every run.
 */
export const FIXED_NOW = new Date("2026-12-08T15:00:00Z");

/** The fake GeoSearch answer for "200 W 79th St" (a point on its curb, south side). */
export const W79_RESULT = {
  label: "200 West 79 Street, Manhattan",
  lng: -73.97921,
  lat: 40.78341,
};

/**
 * Replaces NYC GeoSearch (an external API) with a canned answer, so tests are
 * deterministic and don't depend on the city's service being up. Returns the list of
 * search texts the app sent.
 */
export async function mockGeoSearch(page: Page): Promise<string[]> {
  const queries: string[] = [];
  await page.route("https://geosearch.planninglabs.nyc/**", async (route) => {
    const text = new URL(route.request().url()).searchParams.get("text") ?? "";
    queries.push(text);
    const features = /79/.test(text)
      ? [
          {
            type: "Feature",
            geometry: {
              type: "Point",
              coordinates: [W79_RESULT.lng, W79_RESULT.lat],
            },
            properties: {
              name: "200 WEST 79 STREET",
              borough: "Manhattan",
              label: "200 WEST 79 STREET, Manhattan, New York, NY, USA",
            },
          },
        ]
      : [];
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ type: "FeatureCollection", features }),
    });
  });
  return queries;
}

/** Collects console errors and uncaught exceptions. Check it at the end of a test. */
export function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(`console: ${msg.text()}`);
  });
  page.on("pageerror", (err) => errors.push(`pageerror: ${err.message}`));
  return errors;
}

/** Opens the app with a fixed clock and waits until the risk lines have been drawn. */
export async function openApp(page: Page): Promise<void> {
  await page.clock.setFixedTime(FIXED_NOW);
  await page.goto("/");
  await expect(page.locator("canvas.maplibregl-canvas")).toBeVisible();
  await page.waitForLoadState("networkidle");
}

/** Screen position (CSS pixels) of a point on the starting view, via Web Mercator. */
export function startViewPixel(
  page: Page,
  lng: number,
  lat: number,
): { x: number; y: number } {
  const size = page.viewportSize();
  if (!size) throw new Error("No viewport");
  const world = 512 * 2 ** START_VIEW.zoom;
  const project = (lo: number, la: number) => {
    const s = Math.sin((la * Math.PI) / 180);
    return {
      x: ((lo + 180) / 360) * world,
      y: (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * world,
    };
  };
  const p = project(lng, lat);
  const c = project(START_VIEW.lng, START_VIEW.lat);
  return { x: size.width / 2 + p.x - c.x, y: size.height / 2 + p.y - c.y };
}

/** A fake GeoSearch result: what the user types (a regex) and the place it returns. */
export interface FakePlace {
  match: RegExp;
  /** The street address in capitals, as GeoSearch returns it ("1 PROSPECT PARK WEST"). */
  name: string;
  borough: string;
  lng: number;
  lat: number;
}

/**
 * Like mockGeoSearch, but answers with the given places: each search text gets every place
 * whose `match` it fits. The app lists a place as "<Name In Title Case>, <borough>".
 */
export async function mockGeoSearchPlaces(
  page: Page,
  places: FakePlace[],
): Promise<void> {
  await page.route("https://geosearch.planninglabs.nyc/**", async (route) => {
    const text = new URL(route.request().url()).searchParams.get("text") ?? "";
    const features = places
      .filter((p) => p.match.test(text))
      .map((p) => ({
        type: "Feature",
        geometry: { type: "Point", coordinates: [p.lng, p.lat] },
        properties: {
          name: p.name,
          borough: p.borough,
          label: `${p.name}, ${p.borough}, New York, NY, USA`,
        },
      }));
    await route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ type: "FeatureCollection", features }),
    });
  });
}
