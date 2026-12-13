// A calendar event (.ics) reminding you to move the car before the risk rises (W29).
// Made in the browser; nothing is sent anywhere.

export interface Reminder {
  /** When the risk rises; the event ends then. */
  riskRisesAt: Date;
  /** How long before that the event (and its alert) starts. */
  minutesBefore: number;
  /** The car's street, e.g. "Amsterdam Ave, west side". */
  location: string;
  /** Link back to the spot in the app. */
  url: string;
  /** Used for the file's timestamp and the event's id. */
  now: Date;
}

export const REMINDER_MINUTES = 15;

/** The text of a one-event iCalendar file (RFC 5545). */
export function reminderIcs(r: Reminder): string {
  const end = r.riskRisesAt;
  const start = new Date(end.getTime() - r.minutesBefore * 60_000);
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//NYC Parking Ticket Risk Map//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "BEGIN:VEVENT",
    `UID:${end.getTime()}-${r.now.getTime()}@nycparking`,
    `DTSTAMP:${icsTime(r.now)}`,
    `DTSTART:${icsTime(start)}`,
    `DTEND:${icsTime(end)}`,
    `SUMMARY:${escapeText("Move your car")}`,
    `LOCATION:${escapeText(r.location)}`,
    `DESCRIPTION:${escapeText(
      `The chance of a parking ticket here goes up at ${clock(end)} (an estimate from past tickets, not a guarantee). ${r.url}`,
    )}`,
    `URL:${r.url}`,
    "BEGIN:VALARM",
    "ACTION:DISPLAY",
    `DESCRIPTION:${escapeText("Move your car")}`,
    "TRIGGER:PT0M",
    "END:VALARM",
    "END:VEVENT",
    "END:VCALENDAR",
  ];
  // The format wants CRLF line ends and lines of at most 75 bytes.
  return lines.map(fold).join("\r\n") + "\r\n";
}

/** UTC time as 20261213T130000Z. */
export function icsTime(d: Date): string {
  return d
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}/, "");
}

/** Escape commas, semicolons, backslashes and line breaks in a text value. */
export function escapeText(text: string): string {
  return text
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\r?\n/g, "\\n");
}

/** Split a line longer than 75 bytes; continuation lines start with a space. */
export function fold(line: string): string {
  const encoder = new TextEncoder();
  const parts: string[] = [];
  let current = "";
  let bytes = 0;
  for (const ch of line) {
    const size = encoder.encode(ch).length;
    const limit = parts.length === 0 ? 75 : 74; // the leading space counts
    if (bytes + size > limit) {
      parts.push(current);
      current = "";
      bytes = 0;
    }
    current += ch;
    bytes += size;
  }
  parts.push(current);
  return parts.join("\r\n ");
}

function clock(d: Date): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    hour: "numeric",
    minute: "2-digit",
  }).format(d);
}

/** Make the browser download the reminder as a file (phones offer to add it to the calendar). */
export function downloadIcs(
  text: string,
  filename = "move-your-car.ics",
): void {
  const blob = new Blob([text], { type: "text/calendar;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
