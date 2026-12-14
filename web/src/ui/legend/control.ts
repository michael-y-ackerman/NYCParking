// Map key (bottom-left): what the line colors and widths mean (W6).

import type { IControl } from "maplibre-gl";
import { legendGradient, legendTicks, longStayNote } from "./scale";
import "./legend.css";

export const LEGEND_TITLE = "Chance of a ticket during your stay";
/** The risk layer draws less confident curbs thinner (see lineWidth in riskLayer.ts). */
export const LEGEND_WIDTH_NOTE = "Thinner line: less data, less sure";
const LEGEND_COLOR_DESCRIPTION =
  "Line colors run from green (lowest chance) to dark red (highest).";

export class LegendControl implements IControl {
  private readonly root: HTMLElement;
  private readonly longStay: HTMLElement;

  constructor() {
    this.root = el("div", "maplibregl-ctrl risk-legend");
    this.root.setAttribute("role", "group");
    this.root.setAttribute("aria-label", "Map key");

    const bar = el("div", "risk-legend-bar");
    bar.style.background = legendGradient();
    bar.setAttribute("aria-hidden", "true");

    const ticks = el("div", "risk-legend-ticks");
    for (const tick of legendTicks()) {
      const label = el("span", "", tick.label);
      label.style.left = `${tick.position}%`;
      // Slides from left-aligned at 0 to right-aligned at 100, so end labels stay inside.
      label.style.transform = `translateX(-${tick.position}%)`;
      ticks.append(label);
    }

    const note = el("div", "risk-legend-note");
    const sample = el("span", "risk-legend-thin");
    sample.setAttribute("aria-hidden", "true");
    note.append(sample, LEGEND_WIDTH_NOTE);

    this.longStay = el("div", "risk-legend-long");
    this.longStay.hidden = true;

    this.root.append(
      el("div", "risk-legend-title", LEGEND_TITLE),
      el("span", "risk-legend-sr", LEGEND_COLOR_DESCRIPTION),
      bar,
      ticks,
      note,
      this.longStay,
    );
  }

  /** Show or hide the long-stay note for the chosen stay length. */
  setStay(stayHours: number): void {
    const note = longStayNote(stayHours);
    this.longStay.textContent = note;
    this.longStay.hidden = note === null;
  }

  onAdd(): HTMLElement {
    return this.root;
  }

  onRemove(): void {
    this.root.remove();
  }
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
