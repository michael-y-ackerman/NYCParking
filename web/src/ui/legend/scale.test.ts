import { describe, expect, it } from "vitest";
import { RISK_COLOR_STOPS } from "../../layers/riskLayer";
import { legendGradient, legendTicks, longStayNote } from "./scale";

describe("legendGradient", () => {
  it("places each color where the map's linear scale puts it", () => {
    expect(
      legendGradient([
        [0, "#000000"],
        [0.2, "#111111"],
        [0.8, "#222222"],
      ]),
    ).toBe("linear-gradient(to right, #000000 0%, #111111 25%, #222222 100%)");
  });

  it("uses every map color", () => {
    const gradient = legendGradient();
    for (const [, color] of RISK_COLOR_STOPS) {
      expect(gradient).toContain(color);
    }
  });
});

describe("legendTicks", () => {
  it("labels each stop, marking the top one as open-ended", () => {
    expect(
      legendTicks([
        [0, "#000000"],
        [0.25, "#111111"],
        [0.5, "#222222"],
      ]),
    ).toEqual([
      { position: 0, label: "0%" },
      { position: 50, label: "25%" },
      { position: 100, label: "50%+" },
    ]);
  });
});

describe("longStayNote", () => {
  it("appears from 8 hours", () => {
    expect(longStayNote(6)).toBeNull();
    expect(longStayNote(8)).toBe("Long stays are riskier almost everywhere");
    expect(longStayNote(24)).not.toBeNull();
  });
});
