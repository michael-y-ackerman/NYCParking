import { describe, expect, it } from "vitest";
import { noDataKind, noDataMessage } from "./nodata";
import type { Coverage } from "../../layers/coverage";

const UWS: Coverage = {
  bounds: [
    [-73.995, 40.768],
    [-73.955, 40.806],
  ],
  outline: null,
};

describe("noDataKind", () => {
  it("is 'outside' beyond the covered area", () => {
    // Times Square and Brooklyn.
    expect(noDataKind(UWS, -73.9855, 40.758)).toBe("outside");
    expect(noDataKind(UWS, -73.99, 40.69)).toBe("outside");
  });

  it("is 'nearby' inside the covered area", () => {
    // Middle of Central Park's west half.
    expect(noDataKind(UWS, -73.968, 40.78)).toBe("nearby");
  });

  it("falls back to 'nearby' when the area is unknown", () => {
    expect(noDataKind(null, -73.99, 40.69)).toBe("nearby");
  });
});

describe("noDataMessage", () => {
  it("says 'No data here yet' and offers a way back outside the area", () => {
    const m = noDataMessage("outside");
    expect(m.title).toBe("No data here yet");
    expect(m.text).toContain("Upper West Side");
    expect(m.action).toBe("Show the Upper West Side");
  });

  it("points to nearby streets inside the area, with no button", () => {
    const m = noDataMessage("nearby");
    expect(m.text).toContain("Tap a colored street line");
    expect(m.action).toBeUndefined();
  });
});
