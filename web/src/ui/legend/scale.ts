// The legend's color bar, derived from the map's own color stops so the two can't drift.

import { RISK_COLOR_STOPS } from "../../layers/riskLayer";

export interface Tick {
  /** Where the label sits along the bar, 0–100. */
  position: number;
  /** "0%", "10%" … the last one ends in "+": higher chances get the same color. */
  label: string;
}

type Stops = typeof RISK_COLOR_STOPS;

/** From this stay length on, most curbs turn orange or red, so we say why (W21). */
export const LONG_STAY_HOURS = 8;

/**
 * The note for a long stay, shown in the map key and the spot panel, or null. The colors
 * aren't rescaled, so the same color means the same chance at every stay length.
 */
export function longStayNote(stayHours: number): string | null {
  return stayHours >= LONG_STAY_HOURS
    ? "Long stays are riskier almost everywhere"
    : null;
}

/** Position of a chance (0–1) along the bar: linear, ending at the last color stop. */
function position(p: number, stops: Stops): number {
  return Math.round((p / stops[stops.length - 1][0]) * 1000) / 10;
}

/** CSS gradient with the map's colors, placed like the map's linear color scale. */
export function legendGradient(stops: Stops = RISK_COLOR_STOPS): string {
  const colors = stops.map(([p, color]) => `${color} ${position(p, stops)}%`);
  return `linear-gradient(to right, ${colors.join(", ")})`;
}

/** A percentage label for each color stop. */
export function legendTicks(stops: Stops = RISK_COLOR_STOPS): Tick[] {
  return stops.map(([p], i) => ({
    position: position(p, stops),
    label: `${Math.round(p * 100)}%${i === stops.length - 1 ? "+" : ""}`,
  }));
}
