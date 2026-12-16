// Browser smoke test for "Find a safer spot nearby" (W27). Same setup as smoke.spec.ts:
// NYC GeoSearch is mocked, the clock is fixed, and any console error fails the test.
// Checks behavior and wording, never which curbs or numbers come up, so it works with the
// real risk tiles and the fake sample alike.

import { expect, test, type Page } from "@playwright/test";
import { collectErrors, mockGeoSearch, openApp, W79_RESULT } from "./helpers";

let errors: string[];

test.beforeEach(async ({ page }) => {
  errors = collectErrors(page);
  await mockGeoSearch(page);
  await openApp(page);
});

test.afterEach(() => {
  expect(errors, "console errors").toEqual([]);
});

const panel = (page: Page) =>
  page.getByRole("region", { name: "Ticket risk for this spot" });
const nearby = (page: Page) =>
  panel(page).getByRole("region", { name: "Safer spots nearby" });
const title = (page: Page) => panel(page).getByRole("heading", { level: 2 });

async function searchW79(page: Page): Promise<void> {
  await page.getByRole("combobox", { name: /search/i }).fill("200 W 79th St");
  await page.getByRole("option", { name: W79_RESULT.label }).click();
  await expect(panel(page)).toBeVisible();
  await expect(title(page)).not.toBeEmpty();
}

/** The curb the panel shows, named as in the list: "W 79th St, south side" (W45). */
async function openCurb(page: Page): Promise<string> {
  const street = await title(page).textContent();
  const side = await panel(page)
    .locator('.spot-side[aria-pressed="true"] span:nth-child(2)')
    .textContent();
  return `${street}, ${side?.toLowerCase()}`;
}

test("lists safer spots within a walk, numbered on the map", async ({
  page,
}) => {
  await searchW79(page);
  const yourSpot = await openCurb(page);

  // Pick a walking time (on phones the button may sit below the fold of the sheet).
  const fiveMin = nearby(page).getByRole("button", { name: "5 min" });
  await fiveMin.scrollIntoViewIfNeeded();
  await fiveMin.click();
  await expect(fiveMin).toHaveAttribute("aria-pressed", "true");

  const items = nearby(page).getByRole("listitem");
  await expect(items.first()).toBeVisible();
  const count = await items.count();
  expect(count).toBeGreaterThan(0);
  expect(count).toBeLessThanOrEqual(5);
  await expect(items.first()).toContainText(/about \d+ min walk/);
  await expect(items.first().locator(".nearby-percent")).toHaveText(
    /^[<>]?\d+%$/,
  );
  await expect(nearby(page)).toContainText("Check the signs");

  // One numbered pin per listed spot.
  await expect(page.locator(".nearby-pin")).toHaveCount(count);
  await expect(page.locator(".nearby-pin").first()).toHaveText("1");

  // Tapping a listed spot opens its details and keeps the list.
  const first = items.first().getByRole("button");
  const name = (await first.locator(".nearby-name").textContent()) ?? "";
  await first.click();
  await expect.poll(() => openCurb(page)).toBe(name);
  await expect(first).toHaveAttribute("aria-current", "true");
  await expect(page.locator(".nearby-pin.is-selected")).toHaveText("1");

  // And back to the user's own spot.
  await nearby(page)
    .getByRole("button", { name: /back to your spot/i })
    .click();
  await expect.poll(() => openCurb(page)).toBe(yourSpot);
  await expect(page.locator(".nearby-pin")).toHaveCount(count);

  // Closing the panel clears the pins.
  await panel(page).getByRole("button", { name: "Close" }).click();
  await expect(page.locator(".nearby-pin")).toHaveCount(0);
});

test("a pin on the map opens its spot", async ({ page }) => {
  await searchW79(page);
  await nearby(page).getByRole("button", { name: "10 min" }).click();
  const pin = page.locator(".nearby-pin").first();
  await expect(pin).toBeVisible();
  const name =
    (await nearby(page)
      .getByRole("listitem")
      .first()
      .locator(".nearby-name")
      .textContent()) ?? "";
  // On phones the bottom sheet may cover a pin; this checks it can be tapped.
  await pin.click();
  await expect.poll(() => openCurb(page)).toBe(name);
});
