import { describe, expect, it } from "vitest";
import { readView, writeView } from "./url";

describe("readView", () => {
  it("reads spot, street, start and stay", () => {
    expect(
      readView("?spot=40.78712,-73.97541&street=Amsterdam+Ave&start=38&stay=2"),
    ).toEqual({
      spot: { lat: 40.78712, lng: -73.97541, street: "Amsterdam Ave" },
      start: 38,
      stay: 2,
    });
  });

  it("means 'now' and no spot when nothing is set", () => {
    expect(readView("")).toEqual({ start: "now" });
    expect(readView("?risk=sample")).toEqual({ start: "now" });
  });

  it("ignores bad values", () => {
    expect(readView("?spot=abc&start=200&stay=-1").spot).toBeUndefined();
    expect(readView("?start=200").start).toBe("now");
    expect(readView("?start=1.5").start).toBe("now");
    expect(readView("?stay=0").stay).toBeUndefined();
    expect(readView("?stay=500").stay).toBeUndefined();
    // Outside NYC (Paris), so it isn't used.
    expect(readView("?spot=48.85,2.35").spot).toBeUndefined();
  });

  it("accepts half-hour stays", () => {
    expect(readView("?stay=0.5").stay).toBe(0.5);
  });
});

describe("writeView", () => {
  it("round-trips through readView", () => {
    const view = {
      spot: { lat: 40.787123456, lng: -73.975411, street: "W 79th St" },
      start: 100,
      stay: 4,
    };
    const search = writeView("", view);
    expect(search).toBe(
      "?spot=40.78712%2C-73.97541&street=W+79th+St&start=100&stay=4",
    );
    expect(readView(search)).toEqual({
      spot: { lat: 40.78712, lng: -73.97541, street: "W 79th St" },
      start: 100,
      stay: 4,
    });
  });

  it("keeps other parameters and drops old view values", () => {
    expect(
      writeView("?risk=sample&spot=40.7,-73.9&start=5", { start: "now" }),
    ).toBe("?risk=sample");
  });

  it("returns an empty string when nothing is left", () => {
    expect(writeView("?start=5", { start: "now" })).toBe("");
  });
});
