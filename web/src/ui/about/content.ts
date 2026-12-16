// The words in the About dialog and the first-use notice. Kept here, apart from the DOM code,
// so the copy is easy to review and edit. Plain text only: control.ts adds links safely.

/** One line shown at the bottom of the map until the user dismisses it. */
export const NOTICE_TEXT =
  "Tap any street to see your chance of a ticket on each side. It's an estimate from past tickets, not a guarantee: always follow the posted signs.";

export interface Link {
  text: string;
  href: string;
}

export interface Credit {
  /** What it's used for, e.g. "Parking tickets". */
  what: string;
  /** Who made it, as a link. */
  source: Link;
  /** Optional short note after the link. */
  note?: string;
}

export const ABOUT_TITLE = "About Curbcast";

export const DISCLAIMER_HEADING = "These are estimates";

// Drawn from "Known pitfalls" in PROJECT.md. Makes no claims about how accurate the model is.
export const DISCLAIMER: string[] = [
  "Curbcast estimates your chance of getting a parking ticket at a spot and time, based on tickets New York City issued in past years. For now it covers the Upper West Side.",
  "It only sees tickets that were written, not every car that was parked illegally. A block with few tickets isn't necessarily safe: it may be quiet, its rules may have changed, or the data may have gaps.",
  "Enforcement changes over time, and some spots have very little data. The confidence level tells you how much each estimate has to go on.",
  "A low risk doesn't mean parking is allowed. Always follow the posted signs.",
  "This site isn't legal advice, and it isn't responsible for any ticket you get.",
];

export const CREDITS_HEADING = "Data and map credits";

export const CREDITS: Credit[] = [
  {
    what: "Parking tickets",
    source: {
      text: "NYC Open Data",
      href: "https://opendata.cityofnewyork.us/",
    },
    note: "(Parking Violations Issued, NYC Department of Finance)",
  },
  {
    what: "Streets and blocks",
    source: {
      text: "LION, NYC Department of City Planning",
      href: "https://www.nyc.gov/content/planning/pages/resources/datasets/lion",
    },
  },
  {
    what: "Precinct boundaries",
    source: {
      text: "NYPD, via NYC Open Data",
      href: "https://data.cityofnewyork.us/d/y76i-bdw7",
    },
  },
  {
    what: "City border",
    source: {
      text: "Borough Boundaries, via NYC Open Data",
      href: "https://data.cityofnewyork.us/d/wh2p-dxnf",
    },
  },
  {
    what: "Address search",
    source: {
      text: "NYC GeoSearch, NYC Planning Labs",
      href: "https://geosearch.planninglabs.nyc/",
    },
  },
  {
    what: "Base map",
    source: {
      text: "© OpenStreetMap contributors",
      href: "https://www.openstreetmap.org/copyright",
    },
    note: "(map files by Protomaps, drawn with MapLibre)",
  },
];

export const CREDITS_FOOTNOTE =
  "City data is used as published. The City of New York doesn't run or endorse this site.";

export const PRIVACY_HEADING = "Privacy";

export const PRIVACY: string[] = [
  "Address search: what you type in the search box is sent to NYC GeoSearch, the city's free address lookup, to find matching addresses.",
  "Your location: if you tap the location button, your position is used only inside your browser to move the map. It never leaves your browser.",
  'Your parked car: when you tap "I parked here", the spot and the time are saved only in this browser, on this device. Calendar reminders are made in your browser too. Nothing about your car is sent to us or anyone else.',
  "Shared links: the page address holds the spot you picked, the time and how long you're staying, so a link or bookmark opens the same view. Anyone you send a link to can see that spot.",
  "No accounts, no cookies, no ads and no analytics. Besides your parked car, the site only remembers, on your device, that you've closed the notice at the bottom of the map. To work offline it keeps a copy of its own files in your browser.",
];
