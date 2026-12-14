import { describe, expect, it } from "vitest";
import { mapFileUrl } from "./tiles";

describe("mapFileUrl", () => {
  const base = "https://pub-test.r2.dev";

  it("reads the versioned file from the bucket", () => {
    expect(mapFileUrl(undefined, base, "risk-v1", "risk")).toBe(
      `${base}/risk-v1.pmtiles`,
    );
  });

  it("lets a variable point somewhere else", () => {
    expect(mapFileUrl("/tiles/x.pmtiles", base, "risk-v1", "risk")).toBe(
      "/tiles/x.pmtiles",
    );
  });

  it("treats an empty variable as unset", () => {
    expect(mapFileUrl("", base, "risk-v1", "risk")).toBe(
      `${base}/risk-v1.pmtiles`,
    );
  });

  it("falls back to data/tiles while there is no bucket address", () => {
    expect(mapFileUrl(undefined, "", "basemap-v4", "nyc-basemap")).toBe(
      "/tiles/nyc-basemap.pmtiles",
    );
  });
});
