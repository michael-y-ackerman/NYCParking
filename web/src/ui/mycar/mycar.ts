// "My car" (W29). "I parked here" in the spot panel saves the curb and the time in the
// browser. A small card (bottom-left) then shows the car's street, how long it's been
// parked, the chance of a ticket so far and when the risk next rises, with buttons to go
// back to the car, add a reminder to the calendar, or say you've moved it. A car icon
// marks the spot on the map (marker.ts).
// The panel also gets a "Share" button for a link to the spot.
// Nothing here talks to a server.

import type { IControl, Map as MapLibreMap } from "maplibre-gl";
import { getHolidays, loadHolidays, nycDate } from "../../holidays";
import { writeView } from "../../url";
import type { Spot, SpotPanel } from "../panel";
import {
  describeBlockFace,
  formatDuration,
  formatPercent,
  riskColor,
} from "../panel/format";
import {
  browserStorage,
  carFromSpot,
  clearCar,
  loadCar,
  saveCar,
  type CarStorage,
  type ParkedCar,
} from "./car";
import { downloadIcs, REMINDER_MINUTES, reminderIcs } from "./ics";
import { shareLink } from "./share";
import {
  formatClockTime,
  formatWhen,
  nextRiskyHour,
  riskBetween,
} from "./timing";
import { CarMarker } from "./marker";
import "./mycar.css";

/** How often the card recounts the time parked and the risk so far. */
const TICK_MS = 30_000;

/** How far to zoom in when going back to the car. */
const CAR_ZOOM = 17;

export interface MyCarOptions {
  /** The page address to share for the spot the panel shows (main.ts keeps it current). */
  shareUrl: () => string;
  /** Overrides, for tests. */
  storage?: CarStorage | null;
  clock?: () => Date;
}

export class MyCar implements IControl {
  private readonly map: MapLibreMap;
  private readonly panel: SpotPanel;
  private readonly storage: CarStorage | null;
  private readonly clock: () => Date;
  private readonly shareUrl: () => string;
  private car: ParkedCar | null;
  private readonly marker: CarMarker;
  private timer?: ReturnType<typeof setInterval>;
  private readonly root: HTMLElement;

  constructor(map: MapLibreMap, panel: SpotPanel, options: MyCarOptions) {
    this.map = map;
    this.panel = panel;
    this.storage =
      options.storage === undefined ? browserStorage() : options.storage;
    this.clock = options.clock ?? (() => new Date());
    this.shareUrl = options.shareUrl;
    this.car = loadCar(this.storage);
    this.marker = new CarMarker(map, () => this.showCar());

    this.root = el("section", "maplibregl-ctrl mycar-card");
    this.root.setAttribute("aria-label", "Your parked car");

    panel.setActions((spot) => this.actionsFor(spot));
    this.render();
    void loadHolidays().then(() => this.render());
  }

  onAdd(): HTMLElement {
    this.timer = setInterval(() => this.render(), TICK_MS);
    return this.root;
  }

  onRemove(): void {
    clearInterval(this.timer);
    this.root.remove();
  }

  /** The saved car, or null. */
  getCar(): ParkedCar | null {
    return this.car;
  }

  /** Save the car at a spot, parked now. */
  park(spot: Spot): void {
    const { title } = describeBlockFace(spot.props);
    this.car = carFromSpot(spot.props, title, spot.lng, spot.lat, this.clock());
    saveCar(this.storage, this.car);
    this.render();
    this.panel.refresh();
  }

  /** Forget the car (the user moved it). */
  clear(): void {
    this.car = null;
    clearCar(this.storage);
    this.render();
    this.panel.refresh();
  }

  /** Fly back to the car and open its curb in the panel. */
  showCar(): void {
    const car = this.car;
    if (!car) return;
    this.map.flyTo({
      center: [car.lng, car.lat],
      zoom: Math.max(this.map.getZoom(), CAR_ZOOM),
      essential: true,
    });
    void this.panel.openNearest(car.lng, car.lat, car.street || undefined);
  }

  /** A link that opens the car's spot. */
  private carUrl(car: ParkedCar): string {
    const { origin, pathname, search } = window.location;
    return `${origin}${pathname}${writeView(search, {
      spot: { lat: car.lat, lng: car.lng, street: car.street || undefined },
      start: "now",
    })}`;
  }

  private addReminder(car: ParkedCar, at: Date): void {
    downloadIcs(
      reminderIcs({
        riskRisesAt: at,
        minutesBefore: REMINDER_MINUTES,
        location: car.title,
        url: this.carUrl(car),
        now: this.clock(),
      }),
    );
  }

  /** The panel's extra buttons for a spot. */
  private actionsFor(spot: Spot): HTMLElement[] {
    const nodes: HTMLElement[] = [];
    if (this.car && this.car.id === String(spot.props.id)) {
      nodes.push(el("span", "mycar-here", "Your car is parked here"));
    } else {
      const park = button("I parked here", "spot-action mycar-park");
      park.title = this.car
        ? "Save this spot as your car's (replaces the one saved)"
        : "Save this spot and the time in this browser";
      park.addEventListener("click", () => this.park(spot));
      nodes.push(park);
    }

    const share = button("Share", "mycar-secondary");
    share.title = "Share a link to this spot, time and stay";
    const status = el("span", "mycar-status");
    status.setAttribute("role", "status");
    share.addEventListener("click", async () => {
      const url = this.shareUrl();
      const result = await shareLink(url, "Curbcast: ticket risk here");
      if (result === "copied") status.textContent = "Link copied";
      else if (result === "failed") window.prompt("Copy this link:", url);
    });
    nodes.push(share, status);
    return nodes;
  }

  private render(): void {
    const car = this.car;
    this.root.hidden = car === null;
    this.marker.show(car);
    if (!car) {
      this.root.replaceChildren();
      return;
    }
    const now = this.clock();
    const parkedAt = new Date(car.parkedAt);
    const minutes = Math.max(0, (now.getTime() - car.parkedAt) / 60_000);
    const risk = riskBetween(car.hourly, parkedAt, now);
    const ahead = nextRiskyHour(car.hourly, now);

    // "YOUR CAR  W 79th St": one line, so the card stays small on phones (W31).
    const head = el("div", "mycar-head");
    head.append(
      el("span", "mycar-label", "Your car"),
      el("span", "mycar-title", car.title),
    );
    const since =
      minutes < 1
        ? `Parked just now, at ${formatClockTime(parkedAt)}`
        : `Parked ${formatDuration(minutes / 60)} ago, at ${formatClockTime(parkedAt)}`;
    const meta = el("div", "mycar-meta", since);

    const riskLine = el("div", "mycar-risk", "Chance of a ticket so far: ");
    const percent = el("strong", "", formatPercent(risk));
    percent.style.color = riskColor(risk);
    riskLine.append(percent);

    const aheadLine = el("div", `mycar-ahead mycar-ahead-${ahead.kind}`);
    aheadLine.textContent =
      ahead.kind === "now"
        ? "Risk is up right now"
        : ahead.kind === "at"
          ? `Risk rises at ${formatWhen(ahead.at, now)}`
          : "No risky hour in the next week";
    // The rise may be street cleaning, which is off on holidays (W20).
    const riseDay = ahead.kind === "at" ? ahead.at : now;
    const holiday = getHolidays()[nycDate(riseDay)];
    if (holiday && ahead.kind !== "none") {
      aheadLine.textContent += ` (but no street cleaning that day: ${holiday.name})`;
    }

    const buttons = el("div", "mycar-buttons");
    const show = button("Show car", "mycar-primary");
    show.addEventListener("click", () => this.showCar());
    buttons.append(show);
    if (ahead.kind === "at") {
      const remind = button("Add to calendar", "mycar-secondary");
      remind.title = `A reminder ${REMINDER_MINUTES} minutes before the risk rises`;
      remind.addEventListener("click", () => this.addReminder(car, ahead.at));
      buttons.append(remind);
    }
    const moved = button("I moved it", "mycar-secondary");
    moved.title = "Forget the saved spot";
    moved.addEventListener("click", () => this.clear());
    buttons.append(moved);

    this.root.replaceChildren(head, meta, riskLine, aheadLine, buttons);
  }
}

function button(text: string, className: string): HTMLButtonElement {
  const node = el("button", className, text);
  node.type = "button";
  return node;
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
