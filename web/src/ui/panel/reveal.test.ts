import { describe, expect, it } from "vitest";
import { freeArea, panToReveal, type Box } from "./reveal";

const box = (
  left: number,
  top: number,
  right: number,
  bottom: number,
): Box => ({ left, top, right, bottom });

// A 390x844 phone: controls across the top, the sheet over the bottom 60%.
const view = box(0, 0, 390, 844);
const controls = box(0, 0, 370, 110);
const sheet = box(0, 338, 390, 844);

describe("freeArea", () => {
  it("is the strip between the controls and the sheet on a phone", () => {
    expect(freeArea(view, sheet, controls)).toEqual(box(0, 110, 390, 338));
  });

  it("is left of the card and below the controls in landscape", () => {
    const free = freeArea(
      box(0, 0, 667, 375),
      box(317, 56, 657, 335),
      box(0, 0, 370, 110),
    );
    expect(free).toEqual(box(0, 110, 317, 375));
  });

  it("goes beside the controls when there's no room below them", () => {
    const free = freeArea(
      box(0, 0, 568, 320),
      box(0, 128, 568, 320),
      box(0, 0, 370, 110),
    );
    expect(free).toEqual(box(370, 0, 568, 128));
  });
});

describe("panToReveal", () => {
  it("leaves a spot that can already be seen", () => {
    expect(panToReveal([{ x: 200, y: 220 }], view, sheet, controls)).toBeNull();
  });

  it("moves a spot under the sheet to the middle of the free strip", () => {
    const pan = panToReveal([{ x: 195, y: 422 }], view, sheet, controls);
    // The pin's box is centered 14 px above its point; the strip's middle is y = 224.
    expect(pan).toEqual([0, 184]);
  });

  it("moves a spot hidden under the controls or off the screen", () => {
    expect(
      panToReveal([{ x: 100, y: 60 }], view, sheet, controls),
    ).not.toBeNull();
    expect(
      panToReveal([{ x: -50, y: 220 }], view, sheet, controls),
    ).not.toBeNull();
  });

  it("keeps both the curb and the searched address in view when they fit", () => {
    const pan = panToReveal(
      [
        { x: 195, y: 422 },
        { x: 215, y: 462 },
      ],
      view,
      sheet,
      controls,
    );
    expect(pan).toEqual([10, 204]);
  });

  it("keeps just the curb when the two don't fit", () => {
    const curb = { x: 195, y: 422 };
    expect(
      panToReveal([curb, { x: 195, y: 800 }], view, sheet, controls),
    ).toEqual(panToReveal([curb], view, sheet, controls));
  });

  it("does nothing without points", () => {
    expect(panToReveal([], view, sheet, controls)).toBeNull();
  });
});
