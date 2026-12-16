// W29 in a real browser: "I parked here", the car card, share links that reopen the same
// view, and the calendar reminder download. GeoSearch is mocked (helpers.ts).

import { expect, test, type Page } from "@playwright/test";
import {
  collectErrors,
  FIXED_NOW,
  mockGeoSearch,
  openApp,
  W79_RESULT,
} from "./helpers";

const panel = (page: Page) => page.locator(".spot-panel");
const card = (page: Page) => page.locator(".mycar-card");

let errors: string[];

test.beforeEach(async ({ page }) => {
  errors = collectErrors(page);
  await mockGeoSearch(page);
});

test.afterEach(() => {
  expect(errors).toEqual([]);
});

async function searchW79(page: Page): Promise<void> {
  await page.getByRole("combobox", { name: /search/i }).fill("200 W 79th St");
  await page.getByRole("option", { name: W79_RESULT.label }).click();
  await expect(panel(page).getByRole("heading", { level: 2 })).not.toBeEmpty();
}

test("park here, see the car card, reload, then clear it", async ({ page }) => {
  await openApp(page);
  await searchW79(page);
  const title = await panel(page)
    .getByRole("heading", { level: 2 })
    .textContent();
  const pin = page.getByRole("button", { name: /^Your parked car: W 79th St/ });
  await expect(pin).toBeHidden();

  // The address now holds the spot, so it can be shared or bookmarked.
  await expect(page).toHaveURL(/[?&]spot=40\.78\d+%2C-73\.97\d+/);

  await panel(page).getByRole("button", { name: "I parked here" }).click();
  await expect(panel(page)).toContainText("Your car is parked here");
  await expect(card(page)).toBeVisible();
  await expect(card(page)).toContainText(title ?? "");
  await expect(card(page)).toContainText("Parked just now, at 10 AM");
  // The car icon on the map (W43).
  await expect(pin).toBeVisible();
  await expect(card(page)).toContainText(/Chance of a ticket so far: <1%/);
  // A rise today or tomorrow may add that street cleaning is off (W20).
  await expect(card(page).locator(".mycar-ahead")).toHaveText(
    /^(Risk is up right now|Risk rises at .+?|No risky hour in the next week)( \(but no street cleaning that day: .+\))?$/,
  );

  // A link opens the same spot again; the car is still remembered.
  await page.reload();
  await expect(panel(page).getByRole("heading", { level: 2 })).toHaveText(
    title ?? "",
  );
  await expect(panel(page)).toContainText("Your car is parked here");
  await expect(card(page)).toBeVisible();

  // Going back to the car from elsewhere.
  await panel(page).getByRole("button", { name: "Close" }).click();
  await card(page).getByRole("button", { name: "Show car" }).click();
  await expect(panel(page).getByRole("heading", { level: 2 })).toHaveText(
    title ?? "",
  );

  // The car icon does the same.
  await panel(page).getByRole("button", { name: "Close" }).click();
  await pin.click();
  await expect(panel(page)).toContainText("Your car is parked here");

  // On phones the panel (a bottom sheet) covers the card, so close it first.
  await panel(page).getByRole("button", { name: "Close" }).click();
  await card(page).getByRole("button", { name: "I moved it" }).click();
  await expect(card(page)).toBeHidden();
  await expect(pin).toBeHidden();
  await searchW79(page);
  await expect(
    panel(page).getByRole("button", { name: "I parked here" }),
  ).toBeVisible();
});

test("a link with a time and stay sets the time bar", async ({ page }) => {
  await page.clock.setFixedTime(FIXED_NOW);
  // Hour 38 = Tuesday 2 PM; 2-hour stay.
  await page.goto("/?start=38&stay=2");
  await expect(page.getByRole("button", { name: "Later" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(
    page.getByRole("combobox", { name: "Arrival time" }),
  ).toHaveValue("14");
  await expect(
    page.getByRole("combobox", { name: "How long you're staying" }),
  ).toHaveValue("2");

  // Back to "Now": the time leaves the address, the stay stays.
  await page.getByRole("button", { name: "Now" }).click();
  await expect(page).toHaveURL(/\?stay=2$/);
});

test("the card counts up the risk and offers a reminder", async ({ page }) => {
  // A car saved an hour before FIXED_NOW (Tue 10 AM), on a curb whose risk is 20% at
  // Tue 9 AM (hour 33) and 50% from Tue 4 PM (hour 40).
  const hourly = Array.from({ length: 168 }, (_, i) =>
    i === 33 ? 0.2 : i === 40 ? 0.5 : 0,
  );
  await page.addInitScript(
    (car) => localStorage.setItem("nycparking.car", JSON.stringify(car)),
    {
      v: 1,
      id: "test-curb",
      street: "W 79th St",
      title: "W 79th St, south side",
      lng: W79_RESULT.lng,
      lat: W79_RESULT.lat,
      parkedAt: FIXED_NOW.getTime() - 3_600_000,
      hourly,
    },
  );
  await openApp(page);
  await expect(card(page)).toContainText("W 79th St, south side");
  await expect(card(page)).toContainText("Parked 1 hour ago, at 9 AM");
  await expect(card(page)).toContainText("Chance of a ticket so far: 20%");
  await expect(card(page)).toContainText("Risk rises at 4 PM");

  const [download] = await Promise.all([
    page.waitForEvent("download"),
    card(page).getByRole("button", { name: "Add to calendar" }).click(),
  ]);
  expect(download.suggestedFilename()).toBe("move-your-car.ics");
  const path = await download.path();
  const text = (await import("node:fs")).readFileSync(path, "utf8");
  // Tue 8 Dec 2026, 4 PM NYC = 21:00 UTC; the event starts 15 minutes before.
  expect(text).toContain("DTSTART:20261208T204500Z");
  expect(text).toContain("DTEND:20261208T210000Z");
});

test("share copies the link where there's no share sheet", async ({
  page,
  context,
  browserName,
}) => {
  test.skip(browserName !== "chromium", "Clipboard permissions are Chrome's");
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.addInitScript(() => {
    // Desktop Chrome may have navigator.share; take it away to test the fallback.
    Object.defineProperty(navigator, "share", { value: undefined });
  });
  await openApp(page);
  await searchW79(page);
  await panel(page).getByRole("button", { name: "Share" }).click();
  await expect(panel(page)).toContainText("Link copied");
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied).toContain("spot=");
  expect(copied).toBe(page.url());
});
