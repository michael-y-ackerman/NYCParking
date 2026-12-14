// Lets other parts of the page (the spot panel's week view) set the time bar, without
// needing a reference to it: they send an event, and TimeControl listens.

/** An hour-of-week (NYC time) to arrive at, or "now". */
export type RequestedStart = number | "now";

export const START_REQUEST_EVENT = "parking:set-start";

/** Ask the time bar to move to this arrival time. */
export function requestStart(start: RequestedStart): void {
  document.dispatchEvent(
    new CustomEvent<RequestedStart>(START_REQUEST_EVENT, { detail: start }),
  );
}
