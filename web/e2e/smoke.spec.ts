// Browser smoke test (task W10): the app loads, draws, and its main controls respond.
// NYC GeoSearch is mocked (see helpers.ts). The basemap tiles come from data/tiles via the
// dev server. Nothing comes from outside, so the tests run offline.

import { expect, test, type Page } from "@playwright/test";
import {
  collectErrors,
  mockGeoSearch,
  openApp,
  startViewPixel,
  W79_RESULT,
} from "./helpers";

// A curb on W 79th St between Amsterdam and Columbus (south side). Any block-face drawn
// there will do: the tests check that a panel with a percentage opens, not which block-face
// or which number, so they work with the fake GeoJSON sample and the real PMTiles alike.
const W79_AMS_COL = { lng: -73.976956, lat: 40.782477 };

let errors: string[];
let queries: string[];
/** Requests to other sites, and map fonts or icons that failed to load (only warnings). */
let problems: string[];

test.beforeEach(async ({ page }) => {
  errors = collectErrors(page);
  problems = [];
  page.on("request", (req) => {
    const url = new URL(req.url());
    const mocked = url.hostname === "geosearch.planninglabs.nyc";
    if (url.protocol.startsWith("http") && url.hostname !== "localhost") {
      if (!mocked) problems.push(`outside request: ${url.href}`);
    }
  });
  page.on("console", (msg) => {
    if (/glyph range|could not be loaded/.test(msg.text())) {
      problems.push(msg.text());
    }
  });
  queries = await mockGeoSearch(page);
  await openApp(page);
});

test.afterEach(() => {
  expect(errors, "console errors").toEqual([]);
  expect(problems, "outside requests, missing fonts or icons").toEqual([]);
});

const panel = (page: Page) =>
  page.getByRole("region", { name: "Ticket risk for this spot" });

test("loads with the map, controls and notice", async ({ page }) => {
  await expect(page.getByRole("combobox", { name: /search/i })).toBeVisible();
  await expect(page.getByRole("button", { name: "Now" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(page.getByRole("button", { name: "About" })).toBeVisible();
  await expect(page.getByRole("note")).toContainText("not a guarantee");
  await expect(panel(page)).toBeHidden();
});

test("searching an address drops a pin and opens the spot panel", async ({
  page,
}) => {
  const search = page.getByRole("combobox", { name: /search/i });
  await search.fill("200 W 79th St");
  const result = page.getByRole("option", { name: W79_RESULT.label });
  await expect(result).toBeVisible();
  await result.click();
  expect(queries).toContain("200 W 79th St");

  await expect(page.locator(".maplibregl-marker")).toBeVisible();
  await expect(panel(page)).toBeVisible();
  await expect(panel(page).getByRole("heading", { level: 2 })).not.toBeEmpty();
  await expect(panel(page).locator(".spot-percent")).toHaveText(/^[<>]?\d+%$/);
});

// The fixed "now" (Tue 2026-12-08) is Immaculate Conception: street cleaning is off.
test("says when street cleaning is suspended", async ({ page }) => {
  const text = "Street cleaning suspended today (Immaculate Conception).";
  await expect(page.locator(".time-holiday")).toHaveText(text);
  const search = page.getByRole("combobox", { name: /search/i });
  await search.fill("200 W 79th St");
  await page.getByRole("option", { name: W79_RESULT.label }).click();
  await expect(panel(page).locator(".spot-holiday strong")).toHaveText(text);
});

/** Taps the test block-face on the starting view, retrying while the lines are drawn. */
async function tapBlockFace(page: Page): Promise<void> {
  const { x, y } = startViewPixel(page, W79_AMS_COL.lng, W79_AMS_COL.lat);
  await expect(async () => {
    await page.mouse.click(x, y);
    await expect(panel(page)).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 15_000 });
}

test("tapping a block-face opens the panel with a percentage", async ({
  page,
}) => {
  await tapBlockFace(page);
  await expect(panel(page).getByRole("heading", { level: 2 })).not.toBeEmpty();
  await expect(panel(page).locator(".spot-percent")).toHaveText(/^[<>]?\d+%$/);
  await expect(panel(page).locator(".spot-context")).toContainText(
    "starting now",
  );
  // The detail folds under "More about this spot" (W31).
  await expect(panel(page).locator(".spot-history")).toBeHidden();
  await panel(page).getByText("More about this spot").click();
  // Ticket history and fines (W28), from the block-stats tiles.
  await expect(panel(page).locator(".spot-history")).toContainText(
    "Ticket history here",
  );
  await expect(panel(page).locator(".spot-types li").first()).toBeVisible();
  // What's on the curb (W25), from the curb tiles.
  await expect(panel(page).locator(".spot-curb")).toContainText("tow-away");
  await expect(panel(page).locator(".spot-rules li").first()).toBeVisible();
  await expect(panel(page).locator(".spot-cost")).toContainText(
    /Expected cost: (about \$|under \$1)/,
  );

  // Tapping the close button hides it again.
  await panel(page).getByRole("button", { name: "Close" }).click();
  await expect(panel(page)).toBeHidden();
});

// A tap picks the whole block; the panel offers both sides (W45).
test("a tapped street shows both sides and switches between them", async ({
  page,
}) => {
  await tapBlockFace(page);
  const heading = panel(page).getByRole("heading", { level: 2 });
  await expect(heading).toHaveText("W 79th St");
  const north = panel(page).getByRole("button", { name: /^North side .*%$/ });
  const south = panel(page).getByRole("button", { name: /^South side .*%$/ });
  await expect(south).toHaveAttribute("aria-pressed", "true");

  await north.click();
  await expect(north).toHaveAttribute("aria-pressed", "true");
  await expect(south).toHaveAttribute("aria-pressed", "false");
  await expect(heading).toHaveText("W 79th St");
  await expect(panel(page).locator(".spot-context")).toContainText(
    "on the north side",
  );
  // The big number is the chosen side's.
  const percent = await panel(page).locator(".spot-percent").textContent();
  await expect(north).toContainText(percent ?? "");
});

test("choosing Later, then tapping, shows the later start", async ({
  page,
}) => {
  await page.getByRole("button", { name: "Later" }).click();
  await expect(page.getByRole("button", { name: "Later" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(page.getByRole("combobox", { name: "Day" })).toBeVisible();
  await page.getByRole("combobox", { name: "Arrival time" }).selectOption("3");

  await tapBlockFace(page);
  const context = panel(page).locator(".spot-context");
  await expect(context).not.toContainText("starting now");
  await expect(context).toContainText("3 AM");
});

// On phones the panel is a bottom sheet; the time bar sits at the top so it stays usable (W14).
test("switching Now/Later updates the open panel", async ({ page }) => {
  await tapBlockFace(page);
  const context = panel(page).locator(".spot-context");
  await expect(context).toContainText("starting now");

  // A short timeout: if something covers the button, fail fast instead of waiting 60 s.
  await page.getByRole("button", { name: "Later" }).click({ timeout: 3_000 });
  await expect(context).not.toContainText("starting now");

  // 3 AM and 10 AM give different text (the start time is in it, whatever the risk).
  const hour = page.getByRole("combobox", { name: "Arrival time" });
  await hour.selectOption("3");
  await expect(context).toContainText("3 AM");
  await hour.selectOption("10");
  await expect(context).toContainText("10 AM");

  await page.getByRole("button", { name: "Now" }).click({ timeout: 3_000 });
  await expect(context).toContainText("starting now");
  await expect(page.getByRole("combobox", { name: "Day" })).toBeHidden();
});

// On phones the About button used to sit on top of it (fixed in W14).
test("the use-my-location button can be tapped", async ({ page }) => {
  // trial: check the button could be clicked (nothing on top of it) without clicking it,
  // so no location permission prompt is involved.
  await page
    .getByRole("button", { name: "Use my location" })
    .click({ trial: true, timeout: 3_000 });
});

test("About opens and closes", async ({ page }) => {
  await page.getByRole("button", { name: "About" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("heading").first()).toBeVisible();
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(dialog).toBeHidden();

  // Closing About counts as reading the notice, so it goes away.
  await expect(page.getByRole("note")).toBeHidden();

  // Escape closes it too.
  await page.getByRole("button", { name: "About" }).click();
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
});

test("zoomed out, a button offers to zoom back in to the curbs", async ({
  page,
}) => {
  const hint = page.getByRole("button", { name: /zoom in to see the risk/i });
  await expect(hint).toBeHidden();
  // The map's keyboard zoom: "-" zooms out one level (14.5 → 13.5, below the curbs).
  await page.locator(".maplibregl-canvas").focus();
  await page.keyboard.press("-");
  await expect(hint).toBeVisible();
  await hint.click();
  await expect(hint).toBeHidden();
  expect(errors).toEqual([]);
});

// The bottom sheet used to cover the searched spot (W22). Portrait, short and landscape
// phone screens; the panel is a card on the right on the two wider-than-640 ones.
for (const [width, height] of [
  [390, 844],
  [375, 667],
  [320, 568],
  [844, 390],
  [667, 375],
  [568, 320],
]) {
  test(`the searched spot stays visible at ${width}x${height}`, async ({
    page,
  }, info) => {
    test.skip(info.project.name !== "phone", "phone screens only");
    await page.setViewportSize({ width, height });
    await page.getByRole("combobox", { name: /search/i }).fill("200 W 79th St");
    await page.getByRole("option", { name: W79_RESULT.label }).click();
    await expect(panel(page).locator(".spot-percent")).toBeVisible();

    // The pin must be on screen with nothing (sheet, card, time bar) drawn over it.
    await expect
      .poll(() =>
        page.locator(".maplibregl-marker").evaluate((pin) => {
          const box = pin.getBoundingClientRect();
          return [box.top + 4, box.bottom - 4].every((y) => {
            const hit = document.elementFromPoint(box.x + box.width / 2, y);
            return (
              hit !== null &&
              hit.closest(".spot-panel, .maplibregl-ctrl") === null
            );
          });
        }),
      )
      .toBe(true);
  });
}

// The side card used to cover the time bar and the notice's button at 640-720px wide (W33).
for (const [width, height] of [
  [640, 360],
  [667, 375],
  [700, 500],
  [844, 390],
]) {
  test(`the spot card leaves the controls clear at ${width}x${height}`, async ({
    page,
  }, info) => {
    test.skip(info.project.name !== "phone", "phone screens only");
    await page.setViewportSize({ width, height });
    await page.getByRole("combobox", { name: /search/i }).fill("200 W 79th St");
    await page.getByRole("option", { name: W79_RESULT.label }).click();
    await expect(panel(page).locator(".spot-percent")).toBeVisible();

    const card = await panel(page).boundingBox();
    for (const selector of [".time-ctrl", ".about-notice"]) {
      const box = await page.locator(selector).boundingBox();
      // On short screens the first-use notice steps aside while the panel is open (W36).
      if (selector === ".about-notice" && !box) continue;
      expect(box!.x + box!.width, selector).toBeLessThanOrEqual(card!.x);
    }
  });
}

// Long stays turn most of the map orange or red, so the key and the panel say why (W21).
test("a stay of 8 hours or more gets a note", async ({ page }) => {
  await tapBlockFace(page);
  const note = "Long stays are riskier almost everywhere";
  await expect(page.getByText(note)).toHaveCount(0);

  const stay = page.getByRole("combobox", { name: "How long you're staying" });
  await stay.selectOption("8");
  await expect(panel(page).getByText(note)).toBeVisible();
  // On short screens the key is hidden while the panel is open, so check it after closing.
  await panel(page).getByRole("button", { name: "Close" }).click();
  await expect(
    page.getByRole("group", { name: "Map key" }).getByText(note),
  ).toBeVisible();

  await stay.selectOption("1");
  await expect(page.getByText(note)).toBeHidden();
});
