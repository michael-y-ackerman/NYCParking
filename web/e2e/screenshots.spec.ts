// Screenshots of the app in its main states, for eyeballing layout (not a pass/fail test).
// Run with `npm run e2e:screenshots`; images land in web/e2e/screenshots/ (gitignored),
// one set per project (desktop 1280x720, phone 390x844).

import { expect, test } from "@playwright/test";
import { mockGeoSearch, openApp, W79_RESULT } from "./helpers";

test("@screenshots app states", async ({ page }, info) => {
  await mockGeoSearch(page);
  await openApp(page);
  const shot = (name: string) =>
    page.screenshot({
      path: `e2e/screenshots/${info.project.name}-${name}.png`,
    });

  await shot("1-start");

  await page.getByRole("combobox", { name: /search/i }).fill("200 W 79th St");
  await page.getByRole("option", { name: W79_RESULT.label }).click();
  const panel = page.getByRole("region", { name: "Ticket risk for this spot" });
  await expect(panel).toBeVisible();
  await page.waitForLoadState("networkidle");
  await shot("2-search-panel");

  // Switch to Later with the panel still open (the time bar stays reachable).
  await page.getByRole("button", { name: "Later" }).click();
  await expect(panel.locator(".spot-context")).not.toContainText("now");
  await shot("3-later");

  await page.getByRole("combobox", { name: /search/i }).fill("200 W 79 St");
  await page.getByRole("option", { name: W79_RESULT.label }).click();
  await expect(panel).toBeVisible();
  await page.waitForLoadState("networkidle");
  await shot("4-later-panel");

  // The detail under "More about this spot" (W31), scrolled into view.
  await panel.getByText("More about this spot").click();
  await panel.locator(".spot-week").scrollIntoViewIfNeeded();
  await shot("4b-more");
  await panel.getByText("More about this spot").click();

  // Phones: the sheet's peek and full sizes (W31).
  const grab = panel.getByRole("button", { name: "Resize the panel" });
  if (await grab.isVisible()) {
    await grab.click(); // half -> full
    await shot("4c-sheet-full");
    await grab.click(); // full -> peek
    await shot("4d-sheet-peek");
    await grab.click(); // peek -> half
  }

  await page.getByRole("button", { name: "About" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await shot("5-about");
  await page.keyboard.press("Escape");

  // "Find a safer spot nearby" (W27): the list and the numbered pins.
  await panel.getByRole("button", { name: "5 min" }).click();
  await expect(page.locator(".nearby-pin").first()).toBeVisible();
  await page.waitForLoadState("networkidle");
  await shot("6-nearby");
});

test("@screenshots curb icons and the NYC mask (W31)", async ({
  page,
}, info) => {
  await mockGeoSearch(page);
  // Zoomed in on W 79th St, where the curb icons show; then out, across the Hudson.
  await page.goto("/?spot=40.7835,-73.9790");
  await expect(page.locator("canvas.maplibregl-canvas")).toBeVisible();
  await page.waitForLoadState("networkidle");
  const shot = (name: string) =>
    page.screenshot({
      path: `e2e/screenshots/${info.project.name}-${name}.png`,
    });
  await shot("8-curb-icons");
  await page.locator(".maplibregl-canvas").focus();
  for (let i = 0; i < 4; i++) await page.keyboard.press("-");
  await page.waitForLoadState("networkidle");
  await shot("9-mask");
});

test("@screenshots my car (W29)", async ({ page }, info) => {
  await mockGeoSearch(page);
  await openApp(page);
  const shot = (name: string) =>
    page.screenshot({
      path: `e2e/screenshots/${info.project.name}-${name}.png`,
    });

  await page.getByRole("combobox", { name: /search/i }).fill("200 W 79th St");
  await page.getByRole("option", { name: W79_RESULT.label }).click();
  const panel = page.getByRole("region", { name: "Ticket risk for this spot" });
  await panel.getByRole("button", { name: "I parked here" }).click();
  await page.waitForLoadState("networkidle");
  await shot("6-parked-panel");

  await panel.getByRole("button", { name: "Close" }).click();
  await expect(page.locator(".mycar-card")).toBeVisible();
  await shot("7-car-card");
});
