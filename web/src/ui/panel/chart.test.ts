import { describe, expect, it } from "vitest";
import type { BlockFaceProps } from "../../risk";
import { hourlySeries, riskChartSvg, yTop } from "./chart";

function props(hourly: Record<number, number>): BlockFaceProps {
  const p: Record<string, unknown> = {
    id: "x",
    street: "W 86th St",
    from_street: "Broadway",
    to_street: "Amsterdam Ave",
    side: "N",
    conf: 2,
  };
  for (const [h, v] of Object.entries(hourly)) p[`h${h}`] = v;
  return p as unknown as BlockFaceProps;
}

describe("hourlySeries", () => {
  it("reads hours from the start, wrapping past Sunday night", () => {
    expect(hourlySeries(props({ 166: 0.1, 167: 0.2, 0: 0.3 }), 166, 3)).toEqual(
      [0.1, 0.2, 0.3],
    );
  });

  it("treats missing or bad values as 0 and clamps to 0–1", () => {
    expect(hourlySeries(props({ 1: 2, 2: -1 }), 0, 3)).toEqual([0, 1, 0]);
  });
});

describe("yTop", () => {
  it("rounds up to a nice value", () => {
    expect(yTop(0)).toBe(0.1);
    expect(yTop(0.23)).toBe(0.3);
    expect(yTop(0.75)).toBe(0.8);
    expect(yTop(1)).toBe(1);
  });
});

describe("riskChartSvg", () => {
  const svg = riskChartSvg(props({ 14: 0.25, 15: 0.1 }), 14, 2);

  it("draws one bar per hour shown", () => {
    expect(svg.match(/class="spot-chart-bar"/g)).toHaveLength(12);
  });

  it("labels bars with day, time and percent", () => {
    expect(svg).toContain("<title>Mon 2 PM: 25%</title>");
    expect(svg).toContain("<title>Mon 3 PM: 10%</title>");
  });

  it("labels the axis, using the day name at midnight", () => {
    expect(svg).toContain(">2 PM</text>");
    expect(riskChartSvg(props({}), 21, 1)).toContain(">Tue</text>");
  });

  it("shades the stay", () => {
    // 2 of 12 hours across a 286 px wide plot.
    expect(svg).toMatch(/class="spot-chart-stay"[^>]*width="47.7"/);
  });
});
