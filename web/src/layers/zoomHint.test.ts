import { describe, expect, it } from "vitest";
import { RISK_MIN_ZOOM } from "../risk";
import { needsZoomHint, ZOOM_HINT_TARGET } from "./zoomHint";

describe("needsZoomHint", () => {
  it("is shown only below the zoom where curbs appear", () => {
    expect(needsZoomHint(RISK_MIN_ZOOM - 0.01)).toBe(true);
    expect(needsZoomHint(RISK_MIN_ZOOM)).toBe(false);
    expect(needsZoomHint(17)).toBe(false);
  });

  it("zooms in to where curbs are drawn", () => {
    expect(needsZoomHint(ZOOM_HINT_TARGET)).toBe(false);
  });
});
