// Block-stats data contract (W28), mirroring pipeline/nycparking/schema.py
// (BLOCKSTATS_*, contract 6). Change the contract there first, then here, in the same change.
// A second map-tiles file next to the risk tiles: what gets ticketed on each curb, when,
// and what it costs. Vector tiles can't hold null, so a null property arrives missing.

/** Vector-tile source layer holding the block stats. */
export const BLOCKSTATS_SOURCE_LAYER = "blockstats";

/** How many ticket types each curb lists at most (type1 ... type4). */
export const BLOCKSTATS_TOP_TYPES = 4;

/** Fine zones: Manhattan at or below 96th St (some fines are higher), or anywhere else. */
export type FineZone = "M96" | "other";

export interface BlockStats {
  /** Block-face ID, the same as the risk feature's id. */
  id: string;
  /** Fiscal years the counts come from, comma-separated, e.g. "2016,2026". */
  years: string;
  /** Tickets on this curb in those years. */
  n: number;
  /** Tickets per year. */
  per_year: number;
  /** Average tickets per year of the curbs in the comparison area (usually the precinct). */
  area_per_year: number;
  /** 0–100: percent of curbs in the comparison area with fewer tickets a year. */
  rank: number;
  zone: FineZone;
  /** Average fine in dollars of tickets for parking at this curb; missing if none. */
  fine?: number;
  /** Ticket types, most ticketed first: plain words, count, average fine (may be missing). */
  [type: `type${number}`]: string | undefined;
  [typeCount: `type${number}_n`]: number | undefined;
  [typeFine: `type${number}_fine`]: number | undefined;
  /** Tickets on weekday d (0 = Monday ... 6 = Sunday), NYC time. */
  [weekday: `dow${number}`]: number;
  /** Tickets in clock hour h (0 = midnight–1 AM ... 23), NYC time. */
  [clockHour: `hod${number}`]: number;
}

export interface TicketType {
  name: string;
  count: number;
  /** Average fine in dollars, or null if DOF lists none for these tickets. */
  fine: number | null;
}

/** The curb's ticket types, most ticketed first. */
export function ticketTypes(stats: BlockStats): TicketType[] {
  const out: TicketType[] = [];
  for (let k = 1; k <= BLOCKSTATS_TOP_TYPES; k++) {
    const name = stats[`type${k}`];
    if (typeof name !== "string" || !name) break;
    const fine = Number(stats[`type${k}_fine`]);
    out.push({
      name,
      count: Number(stats[`type${k}_n`]) || 0,
      fine: Number.isFinite(fine) && fine > 0 ? fine : null,
    });
  }
  return out;
}
