import { describe, expect, it } from "vitest";
import carSource from "../mycar/car.ts?raw";
import icsSource from "../mycar/ics.ts?raw";
import timingSource from "../mycar/timing.ts?raw";
import myCarSource from "../mycar/mycar.ts?raw";
import locateSource from "../search/locate.ts?raw";
import { GEOSEARCH_URL } from "../search/geosearch";
import { CREDITS, DISCLAIMER, NOTICE_TEXT, PRIVACY } from "./content";

describe("About copy", () => {
  it("credits every data source, with https links", () => {
    const text = CREDITS.map((c) => `${c.source.text} ${c.note ?? ""}`).join(
      " ",
    );
    for (const name of [
      "OpenStreetMap",
      "Protomaps",
      "NYC Open Data",
      "LION",
      "NYPD",
      "GeoSearch",
    ]) {
      expect(text).toContain(name);
    }
    for (const c of CREDITS) expect(c.source.href).toMatch(/^https:\/\//);
  });

  it("says it's an estimate, not a guarantee", () => {
    expect(NOTICE_TEXT).toMatch(/estimate/);
    expect(NOTICE_TEXT).toMatch(/not a guarantee/);
    expect(DISCLAIMER.join(" ")).toMatch(/tickets that were written/);
  });

  it("privacy note names GeoSearch and keeps location in the browser", () => {
    const privacy = PRIVACY.join(" ");
    expect(privacy).toMatch(/NYC GeoSearch/);
    expect(privacy).toMatch(/never leaves your browser/);
  });

  it("privacy note covers the parked car and shared links", () => {
    const privacy = PRIVACY.join(" ");
    expect(privacy).toMatch(/I parked here/);
    expect(privacy).toMatch(/only in this browser/);
    expect(privacy).toMatch(/link .* can see that spot/);
  });
});

// Guards the privacy note: if these fail, update PRIVACY in content.ts, not just the test.
describe("privacy claims match the code", () => {
  it("search text goes to NYC GeoSearch", () => {
    expect(new URL(GEOSEARCH_URL).hostname).toBe("geosearch.planninglabs.nyc");
  });

  it("the location code makes no network requests", () => {
    expect(locateSource).not.toMatch(
      /\bfetch\(|XMLHttpRequest|sendBeacon|WebSocket/,
    );
  });

  it("the parked-car code makes no network requests", () => {
    for (const source of [carSource, icsSource, timingSource, myCarSource]) {
      expect(source).not.toMatch(
        /\bfetch\(|XMLHttpRequest|sendBeacon|WebSocket/,
      );
    }
  });
});
