// A small bar chart of the hourly ticket chance for the hours ahead, as plain SVG markup.
// No chart library: 12 bars don't need one, and it keeps the bundle small.

import { hourKey, type BlockFaceProps } from "../../risk";
import {
  formatClock,
  formatHourOfWeek,
  formatPercent,
  riskColor,
} from "./format";

export interface ChartOptions {
  /** How many hours to show, starting at the stay's start. */
  hoursShown?: number;
  width?: number;
  height?: number;
}

const DEFAULT_HOURS_SHOWN = 12;
/** Nice round tops for the y-axis, so the scale label reads easily. */
const Y_TOPS = [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.8, 1];

/** Hourly chances (0–1) for `count` hours from `startHour`. */
export function hourlySeries(
  props: BlockFaceProps,
  startHour: number,
  count: number,
): number[] {
  return Array.from({ length: count }, (_, i) => {
    const p = Number(props[hourKey(startHour + i)]);
    return Number.isFinite(p) ? Math.min(Math.max(p, 0), 1) : 0;
  });
}

/** The smallest nice y-axis top that fits `max`. */
export function yTop(max: number): number {
  return Y_TOPS.find((top) => max <= top) ?? 1;
}

/** X-axis label for an hour: the day name at midnight, the clock time otherwise. */
function axisLabel(hourOfWeek: number): string {
  const label = formatHourOfWeek(hourOfWeek);
  return label.endsWith(" 12 AM") ? label.slice(0, 3) : formatClock(hourOfWeek);
}

/**
 * SVG for the chart. Bars use the map's risk colors; hours inside the stay are shaded.
 * Each bar has a tooltip like "Tue 3 PM: 24%".
 */
export function riskChartSvg(
  props: BlockFaceProps,
  startHour: number,
  durationHours: number,
  options: ChartOptions = {},
): string {
  const count = options.hoursShown ?? DEFAULT_HOURS_SHOWN;
  const width = options.width ?? 320;
  const height = options.height ?? 120;
  const pad = { top: 14, right: 4, bottom: 18, left: 30 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;
  const series = hourlySeries(props, startHour, count);
  const top = yTop(Math.max(...series, 0));
  const slot = plotW / count;
  const barW = Math.max(1, slot - 2);
  const baseline = pad.top + plotH;

  const stayW = Math.min(Math.max(durationHours, 0), count) * slot;
  const parts: string[] = [
    `<svg class="spot-chart-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="Chance of a ticket for each of the next ${count} hours">`,
    `<rect class="spot-chart-stay" x="${pad.left}" y="${pad.top - 12}" width="${stayW.toFixed(1)}" height="${plotH + 12}"/>`,
    `<text class="spot-chart-stay-label" x="${pad.left + 3}" y="${pad.top - 3}">Your stay</text>`,
    `<line class="spot-chart-grid" x1="${pad.left}" x2="${width - pad.right}" y1="${pad.top}" y2="${pad.top}"/>`,
    `<text class="spot-chart-ylabel" x="${pad.left - 4}" y="${pad.top + 4}">${Math.round(top * 100)}%</text>`,
    `<text class="spot-chart-ylabel" x="${pad.left - 4}" y="${baseline}">0%</text>`,
  ];
  series.forEach((p, i) => {
    const h = (p / top) * plotH;
    const x = pad.left + i * slot + 1;
    parts.push(
      `<rect class="spot-chart-bar" x="${x.toFixed(1)}" y="${(baseline - h).toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}" fill="${riskColor(p)}"><title>${formatHourOfWeek(startHour + i)}: ${formatPercent(p)}</title></rect>`,
    );
    if (i % 3 === 0) {
      parts.push(
        `<text class="spot-chart-xlabel" x="${x.toFixed(1)}" y="${height - 4}">${axisLabel(startHour + i)}</text>`,
      );
    }
  });
  parts.push(
    `<line class="spot-chart-axis" x1="${pad.left}" x2="${width - pad.right}" y1="${baseline}" y2="${baseline}"/>`,
    "</svg>",
  );
  return parts.join("");
}
