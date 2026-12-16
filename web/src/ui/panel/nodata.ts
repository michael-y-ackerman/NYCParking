// What to say when a searched address or the user's location has no block-face nearby.
// Two cases, told apart by the area the risk data covers (see layers/coverage.ts):
//  - "outside": beyond the area we have data for (a big park, the water, another city).
//  - "nearby": inside that area, just not next to a curb with data (a highway, the middle
//    of a big block). Also used when the area isn't known, since it's never wrong.

import { isCovered, type Coverage } from "../../layers/coverage";

export type NoDataKind = "outside" | "nearby";

export interface NoDataMessage {
  title: string;
  text: string;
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
      title: "No data here",
      text: "We cover street parking in New York City's five boroughs. This spot isn't near a street we have data for, like inside a big park or outside the city.",
    };
  }
  return {
    title: "No street with data right here",
    text: "This spot isn't next to a curb we have data for, like inside a park or on a highway. Tap a colored street line nearby to see its risk.",
  };
}
