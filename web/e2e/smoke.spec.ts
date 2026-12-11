// Browser smoke test (task W10): the app loads, draws, and its main controls respond.
// NYC GeoSearch is mocked (see helpers.ts). The basemap tiles come from data/tiles via the
// dev server, and the map's fonts and icons still load from Protomaps' public site.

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

test.beforeEach(async ({ page }) => {
  errors = collectErrors(page);
  queries = await mockGeoSearch(page);
  await openApp(page);
});

test.afterEach(() => {
  expect(errors, "console errors").toEqual([]);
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
  await expect(panel(page).getByRole("heading")).not.toBeEmpty();
  await expect(panel(page).locator(".spot-percent")).toHaveText(/^[<>]?\d+%$/);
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
  await expect(panel(page).getByRole("heading")).not.toBeEmpty();
  await expect(panel(page).locator(".spot-percent")).toHaveText(/^[<>]?\d+%$/);
  await expect(panel(page).locator(".spot-context")).toContainText(
    "starting now",
  );

  // Tapping the close button hides it again.
  await panel(page).getByRole("button", { name: "Close" }).click();
  await expect(panel(page)).toBeHidden();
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

test("switching Now/Later updates the open panel", async ({ page }, info) => {
  // TODO(follow-up): on phones the spot panel (a bottom sheet) covers the time bar, so the
  // time can't be changed while the panel is open. Expected to fail on the phone project
  // until that's fixed; Playwright then reports it as "unexpectedly passed": remove this line.
  test.fail(info.project.name === "phone", "spot panel covers the time bar");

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

test("the use-my-location button can be tapped", async ({ page }, info) => {
  // TODO(follow-up): on phones the About button sits on top of the search box's
  // "use my location" button. Expected to fail on the phone project until that's fixed.
  test.fail(info.project.name === "phone", "About button covers it");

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
