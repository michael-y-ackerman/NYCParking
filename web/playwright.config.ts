// Browser smoke tests (task W10). Run with `npm run e2e`; kept out of `npm test` (Vitest).
// Uses the Chrome already installed on this machine (channel "chrome"), so Playwright
// never downloads a browser. Playwright starts the Vite dev server itself and stops it
// when the run ends. The dev server (not `vite preview`) is used because only it serves
// the local basemap tiles at /tiles/*.

import { defineConfig, devices } from "@playwright/test";

// Set E2E_PORT to run beside another worktree's smoke test (each needs its own port).
// (The app's tsconfig has no Node types, so declare the one Node global used here.)
declare const process: { env: Record<string, string | undefined> };
const PORT = Number(process.env.E2E_PORT ?? 5199);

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
