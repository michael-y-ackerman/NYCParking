import { describe, expect, it } from "vitest";
import { RISK_COLOR_STOPS } from "../../layers/riskLayer";
import type { BlockFaceProps } from "../../risk";
import {
  confidenceLabel,
  describeBlockFace,
  formatClock,
  formatDuration,
  formatHourOfWeek,
  formatPercent,
  riskColor,
  riskWord,
  toConfidence,
} from "./format";

describe("formatPercent", () => {
  it("rounds to whole percents", () => {
    expect(formatPercent(0.234)).toBe("23%");
    expect(formatPercent(0.5)).toBe("50%");
  });

  it("never shows a flat 0% or 100%", () => {
    expect(formatPercent(0)).toBe("<1%");
    expect(formatPercent(0.004)).toBe("<1%");
    expect(formatPercent(0.999)).toBe(">99%");
    expect(formatPercent(NaN)).toBe("<1%");
  });
});

describe("riskWord", () => {
  it("rises with the chance", () => {
    expect(riskWord(0.05)).toBe("Low risk");
    expect(riskWord(0.2)).toBe("Some risk");
    expect(riskWord(0.45)).toBe("High risk");
    expect(riskWord(0.8)).toBe("Very high risk");
  });
});

describe("confidence", () => {
  it("labels each level", () => {
    expect(confidenceLabel(0)).toBe("Low confidence");
    expect(confidenceLabel(2)).toBe("High confidence");
  });

  it("normalizes tile values", () => {
    expect(toConfidence(2)).toBe(2);
    expect(toConfidence("1")).toBe(1);
    expect(toConfidence(undefined)).toBe(0);
    expect(toConfidence(7)).toBe(0);
  });
});

describe("time formatting", () => {
  it("formats clock times", () => {
    expect(formatClock(0)).toBe("12 AM");
    expect(formatClock(9)).toBe("9 AM");
    expect(formatClock(12)).toBe("12 PM");
    expect(formatClock(38)).toBe("2 PM");
  });

  it("formats day and time, wrapping past the week", () => {
    expect(formatHourOfWeek(0)).toBe("Mon 12 AM");
    expect(formatHourOfWeek(38)).toBe("Tue 2 PM");
    expect(formatHourOfWeek(167)).toBe("Sun 11 PM");
    expect(formatHourOfWeek(168 + 9)).toBe("Mon 9 AM");
  });

  it("formats stay lengths", () => {
    expect(formatDuration(0.5)).toBe("30 min");
    expect(formatDuration(1)).toBe("1 hour");
    expect(formatDuration(3)).toBe("3 hours");
    expect(formatDuration(2.5)).toBe("2 h 30 min");
  });
});

describe("describeBlockFace", () => {
  const props = {
    id: "1L",
    street: "Amsterdam Ave",
    from_street: "W 60th St",
    to_street: "W 61st St",
    side: "W",
    conf: 1,
  } as BlockFaceProps;

  it("names the street, side and cross streets", () => {
    expect(describeBlockFace(props)).toEqual({
      title: "Amsterdam Ave, west side",
      between: "Between W 60th St and W 61st St",
    });
  });

  it("leaves out missing cross streets", () => {
    expect(describeBlockFace({ ...props, to_street: "" }).between).toBe("");
  });
});

describe("riskColor", () => {
  it("matches the map's color stops exactly at each stop", () => {
    for (const [p, color] of RISK_COLOR_STOPS) {
      expect(riskColor(p)).toBe(color);
    }
  });

  it("clamps outside the scale and blends between stops", () => {
    expect(riskColor(-1)).toBe(RISK_COLOR_STOPS[0][1]);
    expect(riskColor(1)).toBe(RISK_COLOR_STOPS[RISK_COLOR_STOPS.length - 1][1]);
    expect(riskColor(0.05)).toMatch(/^#[0-9a-f]{6}$/);
    expect(riskColor(0.05)).not.toBe(riskColor(0));
  });
});
