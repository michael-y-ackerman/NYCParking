// More browser smoke tests (task W17): "No data here yet" (W8), "use my location", and the
// production build. Same setup as smoke.spec.ts: NYC GeoSearch is mocked, the clock is
// fixed, and any console error fails the test. Assertions are on stable wording (from
// src/ui/panel/nodata.ts), never on risk numbers, so real tiles and the sample both work.

// This file runs Vite from Node; tsconfig.json only turns on the browser types.
/// <reference types="node" />

import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import {
  collectErrors,
  FIXED_NOW,
  mockGeoSearchPlaces,
  openApp,
  startViewPixel,
} from "./helpers";

// A curb on W 79th St between Amsterdam and Columbus (south side), as in smoke.spec.ts.
const W79_AMS_COL = { lng: -73.976956, lat: 40.782477 };

// Brooklyn (Grand Army Plaza): in NYC, so search allows it, but far outside the risk data.
const BROOKLYN = {
  match: /prospect/i,
  name: "1 PROSPECT PARK WEST",
  borough: "Brooklyn",
  lng: -73.9701,
  lat: 40.6727,
};

// The Great Lawn in Central Park: inside the risk data's bounding box, but outside the
// coverage outline the tiles carry (about 500 m from the nearest curb with data).
const GREAT_LAWN = {
  match: /great lawn/i,
  name: "GREAT LAWN",
  borough: "Manhattan",
  lng: -73.9665,
  lat: 40.7812,
};

// The middle of the American Museum of Natural History's block: inside the coverage outline
// (holes that small are filled in), but about 120 m from the nearest curb.
const MUSEUM = {
  match: /museum/i,
  name: "AMERICAN MUSEUM OF NATURAL HISTORY",
  borough: "Manhattan",
  lng: -73.974,
  lat: 40.7815,
};

const panel = (page: Page) =>
  page.getByRole("region", { name: "Ticket risk for this spot" });

const percent = /^[<>]?\d+%$/;

/** Types a search and picks its only result. */
async function searchAndPick(page: Page, text: string): Promise<void> {
  await page.getByRole("combobox", { name: /search/i }).fill(text);
  const option = page.getByRole("option").first();
  await expect(option).toBeVisible();
  await option.click();
}

/** Whether the search pin is inside the visible map (it's a DOM element over the canvas). */
async function pinOnScreen(page: Page): Promise<boolean> {
  const box = await page.locator(".maplibregl-marker").boundingBox();
  const size = page.viewportSize();
  if (!box || !size) return false;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  return x >= 0 && x <= size.width && y >= 0 && y <= size.height;
}

test.describe("with the dev server", () => {
  let errors: string[];

  test.beforeEach(async ({ page }) => {
    errors = collectErrors(page);
    await mockGeoSearchPlaces(page, [BROOKLYN, GREAT_LAWN, MUSEUM]);
  });

  test.afterEach(() => {
    expect(errors, "console errors").toEqual([]);
  });

  test("a search outside the Upper West Side says so and can go back", async ({
    page,
  }) => {
    await openApp(page);
    await searchAndPick(page, "1 Prospect Park West");

    await expect(page.locator(".maplibregl-marker")).toBeVisible();
    await expect(panel(page).getByRole("heading", { level: 2 })).toHaveText(
      "No data here yet",
    );
    await expect(panel(page)).toContainText("Upper West Side");
    await expect(panel(page).locator(".spot-percent")).toHaveCount(0);
    // The map flew to Brooklyn, so the pin is on screen.
    await expect.poll(() => pinOnScreen(page)).toBe(true);

    await panel(page)
      .getByRole("button", { name: "Show the Upper West Side" })
      .click();
    await expect(panel(page)).toBeHidden();
    // Back over the Upper West Side, about 12 km north: the Brooklyn pin is off screen.
    await expect.poll(() => pinOnScreen(page)).toBe(false);
  });

  test("a search in Central Park, beside the covered area, is outside it", async ({
    page,
  }) => {
    await openApp(page);
    await searchAndPick(page, "Great Lawn");

    await expect(panel(page).getByRole("heading", { level: 2 })).toHaveText(
      "No data here yet",
    );
  });

  test("a search inside the area but away from any curb says so", async ({
    page,
  }) => {
    await openApp(page);
    await searchAndPick(page, "Museum of Natural History");

    await expect(panel(page).getByRole("heading", { level: 2 })).toHaveText(
      "No street with data right here",
    );
    await expect(panel(page)).toContainText("Tap a colored street line");
    // No "go back" button: we're already in the covered area.
    await expect(
      panel(page).getByRole("button", { name: /^Show/ }),
    ).toHaveCount(0);
    await expect(panel(page).locator(".spot-percent")).toHaveCount(0);
  });

  test.describe("use my location", () => {
    // Playwright fakes the browser's position and pre-grants the permission, so no prompt.
    test.use({
      geolocation: { longitude: W79_AMS_COL.lng, latitude: W79_AMS_COL.lat },
      permissions: ["geolocation"],
    });

    test("drops a pin and opens the panel", async ({ page }) => {
      await openApp(page);
      await page.getByRole("button", { name: "Use my location" }).click();

      await expect(page.locator(".maplibregl-marker")).toBeVisible();
      await expect(panel(page)).toBeVisible();
      await expect(
        panel(page).getByRole("heading", { level: 2 }),
      ).not.toBeEmpty();
      await expect(panel(page).locator(".spot-percent")).toHaveText(percent);
      // The search box shows no error status.
      await expect(
        page.getByText(/couldn't|blocked|outside New York/i),
      ).toHaveCount(0);
    });
  });
});

// The production build, served by `vite preview` (which serves /tiles/* since W9). It runs
// on its own port so it never clashes with the dev server Playwright starts on 5199 or a
// dev server the user runs on 5173. Desktop only: one check of the build is enough.
const PREVIEW_PORT = 5299;
const VITE = join(
  import.meta.dirname,
  "..",
  "node_modules",
  "vite",
  "bin",
  "vite.js",
);

/** Runs Vite (`node vite.js ...`) from web/. Node directly, no shell, so kill() stops it. */
function vite(args: string[]): ChildProcess {
  return spawn(process.execPath, [VITE, ...args], {
    cwd: join(import.meta.dirname, ".."),
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function finished(child: ChildProcess): Promise<number | null> {
  return new Promise((resolve) => child.on("exit", (code) => resolve(code)));
}

async function waitForServer(url: string, timeoutMs: number): Promise<void> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      // Not listening yet.
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`vite preview didn't start at ${url}`);
}

test("the production build loads the map and risk layer", async ({
  page,
}, info) => {
  test.skip(info.project.name !== "desktop", "checked once, on desktop");
  test.setTimeout(180_000);

  // Build into a temporary folder so web/dist (and anyone using it) is left alone.
  const outDir = mkdtempSync(join(tmpdir(), "nycparking-preview-"));
  let server: ChildProcess | undefined;
  try {
    const build = vite(["build", "--outDir", outDir, "--emptyOutDir"]);
    let buildLog = "";
    build.stdout?.on("data", (d) => (buildLog += d));
    build.stderr?.on("data", (d) => (buildLog += d));
    expect(await finished(build), `vite build failed:\n${buildLog}`).toBe(0);

    server = vite([
      "preview",
      "--outDir",
      outDir,
      "--port",
      String(PREVIEW_PORT),
      "--strictPort",
    ]);
    const base = `http://localhost:${PREVIEW_PORT}`;
    await waitForServer(base, 30_000);

    const errors = collectErrors(page);
    const riskTiles: number[] = [];
    page.on("response", (res) => {
      if (new URL(res.url()).pathname === "/tiles/risk.pmtiles")
        riskTiles.push(res.status());
    });

    await page.clock.setFixedTime(FIXED_NOW);
    await page.goto(`${base}/`);
    await expect(page.locator("canvas.maplibregl-canvas")).toBeVisible();
    await page.waitForLoadState("networkidle");

    // The real risk tiles were served (PMTiles reads byte ranges: 206).
    expect(riskTiles.length).toBeGreaterThan(0);
    expect(riskTiles.every((s) => s === 200 || s === 206)).toBe(true);

    // The risk lines are drawn: tapping a curb opens the panel with a percentage.
    const { x, y } = startViewPixel(page, W79_AMS_COL.lng, W79_AMS_COL.lat);
    await expect(async () => {
      await page.mouse.click(x, y);
      await expect(panel(page)).toBeVisible({ timeout: 1_000 });
    }).toPass({ timeout: 15_000 });
    await expect(panel(page).locator(".spot-percent")).toHaveText(percent);

    expect(errors, "console errors").toEqual([]);

    // W29, installable app: the manifest names its icons, the service worker takes over,
    // and the app shell opens again with the network off (the map tiles don't).
    const manifest = await (
      await page.request.get(`${base}/manifest.webmanifest`)
    ).json();
    expect(manifest.display).toBe("standalone");
    for (const icon of manifest.icons) {
      expect((await page.request.get(`${base}${icon.src}`)).ok()).toBe(true);
    }
    await expect
      .poll(() => page.evaluate(() => !!navigator.serviceWorker.controller), {
        timeout: 15_000,
      })
      .toBe(true);
    await page.context().setOffline(true);
    try {
      await page.reload();
      await expect(page.locator("canvas.maplibregl-canvas")).toBeVisible();
      await expect(page.getByRole("button", { name: "Now" })).toBeVisible();
    } finally {
      await page.context().setOffline(false);
    }
  } finally {
    if (server) {
      const exited = finished(server);
      server.kill();
      await exited;
    }
    rmSync(outDir, { recursive: true, force: true });
  }
});
