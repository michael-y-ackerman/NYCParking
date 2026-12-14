// Browser smoke tests (task W10). Run with `npm run e2e`; kept out of `npm test` (Vitest).
// Uses the Chrome already installed on this machine (channel "chrome"), so Playwright
// never downloads a browser. Playwright starts the Vite dev server itself and stops it
// when the run ends. Tests use the dev server; more.spec.ts also
// builds the app and checks it under `vite preview`.

import { defineConfig, devices } from "@playwright/test";

// Set E2E_PORT to run beside another worktree's smoke test (each needs its own port).
// (The app's tsconfig has no Node types, so declare the one Node global used here.)
declare const process: { env: Record<string, string | undefined> };
const PORT = Number(process.env.E2E_PORT ?? 5199);

// The tests read the map files built on this machine, not the public bucket, so they run
// offline. Set on process.env so the dev server and the test's own build both get them.
Object.assign(process.env, {
  VITE_BASEMAP_URL: "/tiles/nyc-basemap.pmtiles",
  VITE_RISK_TILES_URL: "/tiles/risk.pmtiles",
  VITE_BLOCKSTATS_URL: "/tiles/blockstats.pmtiles",
  VITE_CURB_TILES_URL: "/tiles/curb.pmtiles",
});

export default defineConfig({
  testDir: "e2e",
  outputDir: "e2e/test-results",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  expect: { timeout: 15_000 },
  reporter: [["list"]],
  use: {
    baseURL: `http://localhost:${PORT}`,
    channel: "chrome",
    headless: true,
    // NYC time, so "Now" and "Later" labels match what a New Yorker sees.
    timezoneId: "America/New_York",
    locale: "en-US",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    launchOptions: {
      // Headless Chrome has no GPU. SwiftShader is Chrome's built-in software renderer,
      // which lets MapLibre's WebGL draw the map (and the risk lines) without one.
      args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
    },
  },
  projects: [
    {
      name: "desktop",
      use: { ...devices["Desktop Chrome"], channel: "chrome" },
    },
    {
      // iPhone 12-15 screen size, as a touch phone, but still in Chrome.
      name: "phone",
      use: {
        channel: "chrome",
        viewport: { width: 390, height: 844 },
        deviceScaleFactor: 3,
        isMobile: true,
        hasTouch: true,
      },
    },
  ],
  webServer: {
    // --bypass-lock: run alongside your own dev server (port 5173) in the same folder.
    command: `npm run dev -- --port ${PORT} --strictPort --bypass-lock`,
    url: `http://localhost:${PORT}`,
    reuseExistingServer: false,
    timeout: 60_000,
    stdout: "ignore",
    stderr: "pipe",
  },
});
