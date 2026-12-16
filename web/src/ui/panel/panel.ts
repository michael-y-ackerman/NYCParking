// Spot panel: tap a street (or pick a place in search) to see the chance of a ticket
// for your stay, how sure we are, and when to park or move.
// A bottom sheet on phones (peek / half / full, W31), a card on the right on wider screens.
//
// A tap picks the whole block: both sides' chances show as two buttons, and the rest of the
// panel is about the side nearest the tap until the other is chosen (W45, sides.ts).
//
// Order (W31): the answer first (percent, word, when to move, cost), then what you can do
// (park, share, best times, a safer spot nearby). The detail (hour-by-hour chart, the week
// grid, the curb's rules and its ticket history) folds under "More about this spot".

import type {
  MapGeoJSONFeature,
  Map as MapLibreMap,
  PointLike,
} from "maplibre-gl";
import {
  getHolidays,
  loadHolidays,
  suspensionsDuring,
  suspensionText,
  type Suspension,
} from "../../holidays";
import { riskCoverage } from "../../layers/coverage";
import { addCurbLayer } from "../../layers/curbLayer";
import { RISK_LAYER_ID } from "../../layers/riskLayer";
import { longStayNote } from "../legend/scale";
import {
  hourOfWeek,
  RISK_MIN_ZOOM,
  stayRisk,
  type BlockFaceProps,
} from "../../risk";
import { riskChartSvg } from "./chart";
import { curbLoading, curbSection, findCurb } from "./curb";
import {
  confidenceHint,
  confidenceLabel,
  describeBlockFace,
  formatDuration,
  formatHourOfWeek,
  formatPercent,
  riskColor,
  riskWord,
  SIDES,
  toConfidence,
} from "./format";
import { setHighlight } from "./highlight";
import {
  addBlockStats,
  blockStatsLoading,
  costLine,
  findBlockStats,
  historySection,
} from "./history";
import { closestPoint, metersPerPixel } from "./nearest";
import { noDataKind, noDataMessage } from "./nodata";
import { panToReveal } from "./reveal";
import { findOppositeCurb, inSideOrder } from "./sides";
import { nearestPreferringStreet } from "./street";
import { bestTimesSection, moveByLine, weekSection } from "./week";
import "./panel.css";

/**
 * How far from a tap a block-face still counts as tapped: the larger of a finger's width on
 * screen and, zoomed in, a distance on the ground that covers the middle of a wide avenue.
 */
const TAP_RADIUS_PX = 24;
const TAP_RADIUS_M = 18;
/** How far from a searched address or your location (in meters) to look for a curb. */
const PICK_RADIUS_M = 60;
/**
 * For a searched address, how far to look for a curb on the address's own street. A bit
 * wider than PICK_RADIUS_M, so a corner address opens its own street's curb even when the
 * cross street's curb is closer to the point GeoSearch returns.
 */
const STREET_PICK_RADIUS_M = 90;

/** Hour-of-week index (0 = Monday 00:00 NYC time), or "now" for the current NYC hour. */
export type StayStart = number | "now";

export interface StayTime {
  /** When the stay starts. "now" is read from the clock each time the panel renders. */
  start: StayStart;
  /** Length of the stay in hours. */
  durationHours: number;
}

/** The hour-of-week a stay starts at, reading the clock for "now". */
export function startHourOf(start: StayStart): number {
  return start === "now" ? hourOfWeek(new Date()) : start;
}

/** A point on the map, e.g. where the user tapped or the address they searched. */
export interface Place {
  lng: number;
  lat: number;
}

/** A picked curb: its properties and a point on it. */
export interface Spot {
  props: BlockFaceProps;
  lng: number;
  lat: number;
}

/**
 * Told when the panel opens a block-face. `place` is where the user tapped or searched;
 * it's absent when code opened the panel (e.g. picking a spot from the nearby list).
 */
export type OpenListener = (props: BlockFaceProps, place?: Place) => void;

/** Called when the panel opens a curb (the spot) or closes (null). */
export type SpotListener = (spot: Spot | null) => void;

/** Builds extra buttons shown in the panel for a spot (W29: "I parked here", "Share"). */
export type SpotActions = (spot: Spot) => HTMLElement[];

/**
 * How much of a phone screen the bottom sheet takes (W31). "peek" shows the street and the
 * answer, "half" (the default) the main part, "full" everything. Wider screens ignore it.
 */
export type SheetState = "peek" | "half" | "full";
const SHEET_STATES: SheetState[] = ["peek", "half", "full"];
/** A drag on the sheet's handle shorter than this (px) counts as a tap. */
const DRAG_MIN_PX = 24;

export const MORE_LABEL = "More about this spot";

export class SpotPanel {
  private readonly map: MapLibreMap;
  private readonly root: HTMLElement;
  private readonly body: HTMLElement;
  /** Under the spot's details: other features (W27 nearby spots) fill this. */
  readonly extra: HTMLElement;
  /** "More about this spot": kept across redraws so it stays open or closed. */
  private readonly more: HTMLDetailsElement;
  private readonly moreBody: HTMLElement;
  private readonly note: HTMLElement;
  private sheet: SheetState = "half";
  private readonly openListeners: OpenListener[] = [];
  private readonly clearListeners: (() => void)[] = [];
  private stay: StayTime;
  private selected: Spot | null = null;
  /** The curb across the street from `selected`, if the map has it. */
  private opposite: Spot | null = null;
  private readonly listeners = new Set<SpotListener>();
  private actions: SpotActions | null = null;
  /** Bumped on every pick, so a slow pick never overrides a newer one. */
  private pickToken = 0;
  /** True while waiting for the block-stats tiles to load, to re-render once. */
  private waitingForStats = false;

  /**
   * @param statsUrl absolute URL of the block-stats .pmtiles file (ticket history and
   *   fines, W28). Without it the panel shows no history section.
   */
  constructor(map: MapLibreMap, stay: StayTime, statsUrl?: string) {
    this.map = map;
    this.stay = stay;
    if (statsUrl) addBlockStats(map, statsUrl);
    // What's on each curb (W25): map badges and the panel's "On this curb".
    addCurbLayer(map);
    void loadHolidays().then(() => this.refresh());

    this.root = document.createElement("section");
    this.root.className = "spot-panel";
    this.root.setAttribute("aria-label", "Ticket risk for this spot");
    this.root.hidden = true;

    const close = document.createElement("button");
    close.type = "button";
    close.className = "spot-close";
    close.setAttribute("aria-label", "Close");
    close.textContent = "×";
    close.addEventListener("click", () => this.close());

    this.body = document.createElement("div");
    this.body.className = "spot-body";
    this.body.setAttribute("aria-live", "polite");

    this.extra = document.createElement("div");
    this.extra.className = "spot-extra";

    this.more = el("details", "spot-more");
    const summary = el("summary", "spot-more-summary");
    summary.append(
      el("span", "spot-more-title", MORE_LABEL),
      el(
        "span",
        "spot-more-hint",
        "Hour by hour, the week, curb rules, ticket history",
      ),
    );
    this.moreBody = el("div", "spot-more-body");
    this.more.append(summary, this.moreBody);
    // Opening the detail from a peeking sheet makes room for it.
    this.more.addEventListener("toggle", () => {
      if (this.more.open && this.sheet === "peek") this.setSheet("half");
    });

    this.note = el(
      "p",
      "spot-note",
      "Estimate from past tickets. Not a guarantee. Always follow the posted signs.",
    );

    this.root.append(
      this.sheetHandle(),
      close,
      this.body,
      this.extra,
      this.more,
      this.note,
    );
    this.applySheet("half");
    document.body.append(this.root);

    this.root.addEventListener("keydown", (e) => {
      if (e.key === "Escape") this.close();
    });

    map.on("click", (e) => {
      const scale = metersPerPixel(e.lngLat.lat, map.getZoom());
      const radiusPx = Math.max(TAP_RADIUS_PX, TAP_RADIUS_M / scale);
      const feature = this.featureNear(
        e.lngLat.lng,
        e.lngLat.lat,
        e.point,
        radiusPx,
        radiusPx * scale,
      );
      if (feature) this.open(feature.props, feature, e.lngLat);
      else this.close();
    });
    // Show a hand cursor over block-faces on desktop, so they look tappable.
    map.on("mouseenter", RISK_LAYER_ID, () => {
      map.getCanvas().style.cursor = "pointer";
    });
    map.on("mouseleave", RISK_LAYER_ID, () => {
      map.getCanvas().style.cursor = "";
    });
  }

  /**
   * The phone sheet's grab handle: tap to step peek, half, full and back to peek, or drag
   * it up or down a step (down from peek closes). Hidden on wider screens.
   */
  private sheetHandle(): HTMLButtonElement {
    const handle = el("button", "spot-grab");
    handle.type = "button";
    handle.setAttribute("aria-label", "Resize the panel");
    let from: number | null = null;
    let dragged = false;
    handle.addEventListener("pointerdown", (e) => {
      from = e.clientY;
      dragged = false;
      handle.setPointerCapture(e.pointerId);
    });
    handle.addEventListener("pointercancel", () => {
      from = null;
    });
    handle.addEventListener("pointerup", (e) => {
      if (from === null) return;
      const dy = e.clientY - from;
      from = null;
      if (Math.abs(dy) < DRAG_MIN_PX) return;
      dragged = true;
      const next = SHEET_STATES.indexOf(this.sheet) + (dy < 0 ? 1 : -1);
      if (next < 0) this.close();
      else this.setSheet(SHEET_STATES[Math.min(next, SHEET_STATES.length - 1)]);
    });
    handle.addEventListener("click", () => {
      if (dragged) {
        dragged = false;
        return;
      }
      const i = SHEET_STATES.indexOf(this.sheet);
      this.setSheet(SHEET_STATES[(i + 1) % SHEET_STATES.length]);
    });
    return handle;
  }

  /** Set the phone sheet's size and keep the picked spot in view. */
  setSheet(state: SheetState): void {
    this.applySheet(state);
    if (state === "peek") this.root.scrollTop = 0;
    const spot = this.selected;
    if (spot) requestAnimationFrame(() => this.reveal([spot]));
  }

  private applySheet(state: SheetState): void {
    this.sheet = state;
    this.root.dataset.sheet = state;
  }

  /** Change the stay (the time controls call this). Re-renders an open panel. */
  update(start: StayStart, durationHours: number): void {
    this.stay = { start, durationHours };
    if (this.selected) this.render();
  }

  /** The stay the panel is showing. */
  getStay(): StayTime {
    return this.stay;
  }

  /** Call `listener` whenever the panel opens a block-face. */
  onOpen(listener: OpenListener): void {
    this.openListeners.push(listener);
  }

  /** Call `listener` when the panel closes or no longer shows a block-face. */
  onClear(listener: () => void): void {
    this.clearListeners.push(listener);
  }

  /**
   * Show the panel for a block-face's properties, at a point on that curb (`at`).
   * `place` is where the user tapped or searched; leave it out when opening from code.
   */
  open(
    props: BlockFaceProps,
    at: { lng: number; lat: number },
    place?: Place,
  ): void {
    this.pickToken++;
    this.selected = { props, lng: at.lng, lat: at.lat };
    this.opposite = this.findOpposite(this.selected);
    setHighlight(
      this.map,
      String(props.id),
      this.opposite && String(this.opposite.props.id),
    );
    // A freshly opened sheet starts at half height; an open one keeps the size it has.
    if (this.root.hidden) this.applySheet("half");
    this.render();
    this.root.hidden = false;
    this.root.scrollTop = 0;
    const where = place ? { lng: place.lng, lat: place.lat } : undefined;
    for (const listener of this.openListeners) listener(props, where);
    this.notify();
    // Last, once the panel has its full height (listeners add to it).
    this.reveal(where ? [at, where] : [at]);
  }

  /**
   * If the panel or the controls hide the picked spot, ease the map so it shows (W22).
   * The first place matters most (see panToReveal).
   */
  private reveal(places: Place[]): void {
    const container = this.map.getContainer();
    const origin = container.getBoundingClientRect();
    const onMap = (box: DOMRect) => ({
      left: box.left - origin.left,
      top: box.top - origin.top,
      right: box.right - origin.left,
      bottom: box.bottom - origin.top,
    });
    const controls = container.querySelector(".maplibregl-ctrl-top-left");
    const pan = panToReveal(
      places.map((p) => this.map.project([p.lng, p.lat])),
      {
        left: 0,
        top: 0,
        right: container.clientWidth,
        bottom: container.clientHeight,
      },
      onMap(this.root.getBoundingClientRect()),
      controls ? onMap(controls.getBoundingClientRect()) : null,
    );
    if (pan) this.map.panBy(pan, { duration: 300 });
  }

  close(): void {
    this.pickToken++;
    const wasOpen = this.selected !== null;
    this.selected = null;
    this.opposite = null;
    this.root.hidden = true;
    setHighlight(this.map, null);
    this.clear();
    if (wasOpen) this.notify();
  }

  private clear(): void {
    for (const listener of this.clearListeners) listener();
  }

  /** The curb the panel shows, or null. */
  getSpot(): Spot | null {
    return this.selected;
  }

  /** Listen for the panel opening a curb or closing. Returns a function that stops it. */
  onChange(listener: SpotListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Set the extra buttons shown for a spot, below the answer. */
  setActions(actions: SpotActions | null): void {
    this.actions = actions;
    this.refresh();
  }

  /** Redraw an open panel (e.g. after something its buttons show has changed). */
  refresh(): void {
    if (this.selected) this.render();
  }

  private notify(): void {
    for (const listener of this.listeners) listener(this.selected);
  }

  /**
   * Open the panel for the block-face nearest a place (a search result or the user's
   * location). Waits for the map to finish moving there, since only drawn block-faces
   * can be found. If no block-face is close enough, says why instead ("No data here yet"
   * outside the covered area) and returns false. With `street` (a searched address's
   * street), a block-face on that street is preferred over a closer cross street.
   */
  openNearest(lng: number, lat: number, street?: string): Promise<boolean> {
    const token = ++this.pickToken;
    return new Promise((resolve) => {
      this.map.once("idle", () => {
        if (token !== this.pickToken) return resolve(false);
        const radiusM = street ? STREET_PICK_RADIUS_M : PICK_RADIUS_M;
        const radiusPx = Math.ceil(
          radiusM / metersPerPixel(lat, this.map.getZoom()),
        );
        const point = this.map.project([lng, lat]);
        const feature = this.featureNear(
          lng,
          lat,
          point,
          radiusPx,
          PICK_RADIUS_M,
          street,
        );
        if (feature) this.open(feature.props, feature, { lng, lat });
        else void this.showNoData(lng, lat, token);
        resolve(feature !== null);
      });
    });
  }

  /** Explain that a picked place has no block-face nearby, and why. */
  private async showNoData(
    lng: number,
    lat: number,
    token: number,
  ): Promise<void> {
    const wasOpen = this.selected !== null;
    this.selected = null;
    this.opposite = null;
    if (wasOpen) this.notify();
    setHighlight(this.map, null);
    this.clear();
    const coverage = await riskCoverage(this.map);
    if (token !== this.pickToken) return;
    const message = noDataMessage(noDataKind(coverage, lng, lat));

    const nodes: HTMLElement[] = [
      el("h2", "spot-title", message.title),
      el("p", "spot-nodata", message.text),
    ];
    if (message.action && coverage) {
      const button = el("button", "spot-action", message.action);
      button.type = "button";
      button.addEventListener("click", () => {
        this.close();
        // The whole area may fit only below the zoom where curbs are drawn (C3): then
        // show its middle at that zoom instead.
        const camera = this.map.cameraForBounds(coverage.bounds, {
          padding: 40,
        });
        this.map.easeTo({
          ...camera,
          zoom: Math.max(camera?.zoom ?? 0, RISK_MIN_ZOOM + 0.5),
          essential: true,
        });
      });
      nodes.push(button);
    }
    this.body.replaceChildren(...nodes);
    this.more.hidden = true;
    this.note.hidden = true;
    if (this.root.hidden) this.applySheet("half");
    this.root.hidden = false;
    this.reveal([{ lng, lat }]);
  }

  /**
   * The drawn block-face nearest (lng, lat) within a square of `radiusPx` around `point`.
   * With `street`, one on that street (within STREET_PICK_RADIUS_M) wins.
   */
  private featureNear(
    lng: number,
    lat: number,
    point: { x: number; y: number },
    radiusPx: number,
    maxMeters = Infinity,
    street?: string,
  ): Spot | null {
    if (!this.map.getLayer(RISK_LAYER_ID)) return null;
    const box: [PointLike, PointLike] = [
      [point.x - radiusPx, point.y - radiusPx],
      [point.x + radiusPx, point.y + radiusPx],
    ];
    const features: MapGeoJSONFeature[] = this.map.queryRenderedFeatures(box, {
      layers: [RISK_LAYER_ID],
    });
    const nearest = nearestPreferringStreet(
      features,
      lng,
      lat,
      street,
      maxMeters,
      STREET_PICK_RADIUS_M,
    );
    if (!nearest) return null;
    const [pointLng, pointLat] = closestPoint(nearest.feature, lng, lat) ?? [
      lng,
      lat,
    ];
    return {
      props: nearest.feature.properties as BlockFaceProps,
      lng: pointLng,
      lat: pointLat,
    };
  }

  /** The curb across the street, from the map tiles already loaded. */
  private findOpposite({ props, lng, lat }: Spot): Spot | null {
    const layer = this.map.getLayer(RISK_LAYER_ID);
    if (!layer) return null;
    const features = this.map.querySourceFeatures(layer.source, {
      sourceLayer: layer.sourceLayer,
      filter: ["==", ["get", "street"], props.street],
    });
    const feature = findOppositeCurb(features, props, lng, lat);
    if (!feature) return null;
    const [oLng, oLat] = closestPoint(feature, lng, lat) ?? [lng, lat];
    return {
      props: feature.properties as BlockFaceProps,
      lng: oLng,
      lat: oLat,
    };
  }

  /** Both sides of the block with their chances; the pressed one is what the panel shows. */
  private sideButtons(
    spot: Spot,
    opposite: Spot,
    startHour: number,
    hours: number,
  ): HTMLElement {
    const group = el("div", "spot-sides");
    group.setAttribute("role", "group");
    group.setAttribute("aria-label", "Side of the street");
    for (const curb of inSideOrder([spot, opposite])) {
      const risk = stayRisk(curb.props, startHour, hours);
      const side = SIDES[curb.props.side];
      const button = el("button", "spot-side");
      button.type = "button";
      button.dataset.pick = `side-${curb.props.side}`;
      button.setAttribute("aria-pressed", String(curb === spot));
      const dot = el("span", "spot-side-dot");
      dot.style.background = riskColor(risk);
      button.append(
        dot,
        el("span", "", side.charAt(0).toUpperCase() + side.slice(1)),
        el("span", "spot-side-risk", formatPercent(risk)),
      );
      button.addEventListener("click", () => {
        // Same as tapping that curb on the map.
        if (curb !== spot) this.open(curb.props, curb, curb);
      });
      group.append(button);
    }
    return group;
  }

  private render(): void {
    const spot = this.selected;
    if (!spot) return;
    const props = spot.props;
    const { start: stayStart, durationHours } = this.stay;
    const startHour = startHourOf(stayStart);
    const risk = stayRisk(props, startHour, durationHours);
    const conf = toConfidence(props.conf);
    const { title, between } = describeBlockFace(props);
    const start = stayStart === "now" ? "now" : formatHourOfWeek(startHour);

    // With both sides on offer the heading is the street; the buttons say which side.
    const opposite = this.opposite;
    const heading = el("h2", "spot-title", opposite ? props.street : title);
    const sides = opposite
      ? this.sideButtons(spot, opposite, startHour, durationHours)
      : null;
    const sub = el("p", "spot-between", between);
    sub.hidden = between === "";

    const big = el("div", "spot-percent", formatPercent(risk));
    big.style.color = riskColor(risk);
    const word = el("div", "spot-word", riskWord(risk));
    const context = el(
      "p",
      "spot-context",
      `chance of a ticket if you park ${sides ? `on the ${SIDES[props.side]}` : "here"} for ${formatDuration(durationHours)}, starting ${start}`,
    );
    const answer = el("div", "spot-answer");
    const number = el("div", "spot-number");
    number.append(big, word);
    answer.append(number, context);

    const longStayText = longStayNote(durationHours);
    const longStay = longStayText
      ? el("p", "spot-long", `${longStayText}.`)
      : null;

    const confidence = el("p", `spot-conf spot-conf-${conf}`);
    confidence.append(
      el("strong", "", confidenceLabel(conf)),
      document.createTextNode(`. ${confidenceHint(conf)}`),
    );

    const chart = el("figure", "spot-chart");
    const caption = el("figcaption", "", "Chance of a ticket, hour by hour");
    chart.append(caption);
    chart.insertAdjacentHTML(
      "beforeend",
      riskChartSvg(props, startHour, durationHours),
    );

    // Ticket history and fines (W28), from the block-stats tiles.
    const stats = findBlockStats(this.map, String(props.id));
    // The curb's rules, hydrants and bus stops (W25), from the curb tiles.
    const curb = findCurb(this.map, String(props.id));
    if (!stats || !curb) this.renderWhenStatsLoad(props);
    const cost = stats ? costLine(stats, risk) : null;
    const history = stats ? historySection(stats) : null;

    // Planning ahead (W30): when to move, the best times, and the whole week.
    const clock = new Date();
    const nowHour = hourOfWeek(clock);
    const holidays = suspensionsDuring(
      getHolidays(),
      clock,
      startHour,
      durationHours,
    );
    const moveBy = moveByLine(
      clock,
      props,
      startHour,
      durationHours,
      stayStart === "now" ? clock.getMinutes() : null,
      getHolidays(),
    );

    const actions = el("div", "spot-actions");
    actions.append(...(this.actions?.(spot) ?? []));
    actions.hidden = actions.childElementCount === 0;

    // Redrawing replaces the buttons, so remember which planning button had focus.
    const focused = this.root.contains(document.activeElement)
      ? (document.activeElement as HTMLElement).dataset.pick
      : undefined;

    // The answer and what to do about it.
    this.body.replaceChildren(
      heading,
      sub,
      ...(sides ? [sides] : []),
      answer,
      ...(holidays.length ? [holidayNotice(holidays, clock)] : []),
      ...(longStay ? [longStay] : []),
      ...(moveBy ? [moveBy] : []),
      ...(cost ? [cost] : []),
      actions,
      confidence,
      bestTimesSection(
        props,
        nowHour,
        durationHours,
        // The seven days the best times and the week grid cover.
        suspensionsDuring(getHolidays(), clock, nowHour - (nowHour % 24), 168),
      ),
    );
    // The detail, folded away.
    this.moreBody.replaceChildren(
      chart,
      weekSection(props, nowHour, startHour, durationHours),
      ...(curb ? [curbSection(curb, risk)] : []),
      ...(history ? [history] : []),
    );
    this.more.hidden = false;
    this.note.hidden = false;
    if (focused) {
      this.root
        .querySelector<HTMLElement>(`[data-pick="${focused}"]`)
        ?.focus({ preventScroll: true });
    }
  }

  /** If the block-stats or curb tiles are still loading, render again once idle. */
  private renderWhenStatsLoad(props: BlockFaceProps): void {
    const loading = blockStatsLoading(this.map) || curbLoading(this.map);
    if (this.waitingForStats || !loading) return;
    this.waitingForStats = true;
    this.map.once("idle", () => {
      this.waitingForStats = false;
      if (this.selected?.props !== props) return;
      this.render();
      // The history makes the panel taller, which may now cover the spot.
      this.reveal([this.selected]);
    });
  }
}

/** Which days of the stay have rules suspended (W20). The chance isn't adjusted. */
function holidayNotice(holidays: Suspension[], now: Date): HTMLElement {
  const notice = el("div", "spot-holiday");
  for (const holiday of holidays) {
    notice.append(el("strong", "", suspensionText(holiday, now)));
  }
  const rest = holidays.some((h) => h.meters)
    ? "Rules that apply every day, like hydrants and No Standing Anytime, still count."
    : "Other rules are still enforced.";
  notice.append(
    el("p", "", `${rest} The chance shown is for an ordinary day.`),
  );
  return notice;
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
