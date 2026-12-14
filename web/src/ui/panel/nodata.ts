// What to say when a searched address or the user's location has no block-face nearby.
// Two cases, told apart by the area the risk data covers (see layers/coverage.ts):
//  - "outside": beyond the area we have data for. Offer to go back to it.
//  - "nearby": inside that area, just not next to a curb with data (a park, a highway, the
//    middle of a big block). Also used when the area isn't known, since it's never wrong.

import { isCovered, type Coverage } from "../../layers/coverage";

/** Plain-English name of the area with data. Update when coverage grows. */
export const COVERAGE_NAME = "the Upper West Side";

export type NoDataKind = "outside" | "nearby";

export interface NoDataMessage {
  title: string;
  text: string;
  /** Label for a button that shows the covered area, if one makes sense. */
  action?: string;
}

export function noDataKind(
  coverage: Coverage | null,
  lng: number,
  lat: number,
): NoDataKind {
  return coverage && !isCovered(coverage, lng, lat) ? "outside" : "nearby";
}

export function noDataMessage(kind: NoDataKind): NoDataMessage {
  if (kind === "outside") {
    return {
      title: "No data here yet",
      text: `For now we cover ${COVERAGE_NAME} in Manhattan. More of the city is coming.`,
      action: `Show ${COVERAGE_NAME}`,
    };
  }
  return {
    title: "No street with data right here",
    text: "This spot isn't next to a curb we have data for, like inside a park or on a highway. Tap a colored street line nearby to see its risk.",
  };
}
