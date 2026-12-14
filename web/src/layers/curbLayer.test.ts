import { describe, expect, it } from "vitest";
import { badgeSvg, CURB_BADGES } from "./curbLayer";
import type { CurbPointKind } from "../curb";

const KINDS = Object.keys(CURB_BADGES) as CurbPointKind[];

describe("curb icons", () => {
  it.each(KINDS)("draws %s as an SVG in its color, with no letter", (kind) => {
    const svg = badgeSvg(kind);
    expect(svg.startsWith("<svg")).toBe(true);
    expect(svg.endsWith("</svg>")).toBe(true);
    expect(svg).toContain(`fill="${CURB_BADGES[kind].color}"`);
    expect(svg).not.toMatch(/<text/);
  });

  it("gives each kind a different drawing", () => {
    const drawings = new Set(KINDS.map((kind) => badgeSvg(kind)));
    expect(drawings.size).toBe(KINDS.length);
  });

  it("sets the size when asked", () => {
    expect(badgeSvg("hydrant", 48)).toContain('width="48" height="48"');
  });
});
