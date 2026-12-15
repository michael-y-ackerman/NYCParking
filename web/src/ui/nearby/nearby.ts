// "Find a safer spot nearby" (W27): from the spot the user picked and their stay, rank the
// block-faces within a short walk by the chance of a ticket. The best few are numbered on
// the map and listed in the spot panel; tapping one opens its details.
//
// Reads block-faces from the risk tiles the map has loaded, so it first fits the map to
// the walking circle (which also shows the user the numbered spots) and waits for it.

import {
  Marker,
  type FitBoundsOptions,
  type LineLayerSpecification,
  type Map as MapLibreMap,
} from "maplibre-gl";
import {
  RISK_CASING_LAYER_ID,
  RISK_LAYER_ID,
  RISK_SOURCE_ID,
} from "../../layers/riskLayer";
import { RISK_MIN_ZOOM, stayRisk, type BlockFaceProps } from "../../risk";
import {
  describeBlockFace,
  formatPercent,
  riskColor,
  riskWord,
  toConfidence,
} from "../panel/format";
import { startHourOf, type Place, type SpotPanel } from "../panel";
import {
  boundsAround,
  radiusMetersFor,
  rankNearby,
  WALK_CHOICES,
  type NearbySpot,
  type RiskFeature,
  type WalkMinutes,
} from "./rank";
import { INK } from "../tokens";
import "./nearby.css";

export const NEARBY_LAYER_ID = "nearby-spots";

/**
 * Nudge each pin toward its curb (screen pixels), so the two curbs of one block don't get
 * pins on top of each other. Manhattan's grid is tilted, but "north" is still mostly up.
 */
const PIN_OFFSETS: Record<string, [number, number]> = {
  N: [0, -13],
  S: [0, 13],
  E: [13, 0],
  W: [-13, 0],
};

/** Don't zoom in past this when the walk is short (keeps some streets in view). */
const MAX_FIT_ZOOM = 17;

interface Origin {
  props: BlockFaceProps;
  place: Place;
  /** A point on the user's own curb. */
  at: Place;
}

export class NearbyFinder {
  private readonly map: MapLibreMap;
  private readonly panel: SpotPanel;
  private readonly root: HTMLElement;
  private origin: Origin | null = null;
  private minutes: WalkMinutes | null = null;
  private spots: NearbySpot[] = [];
  /** The listed spot whose details the panel shows, if any. */
  private selectedId: string | null = null;
  private markers: Marker[] = [];
  /** Bumped on every search or reset, so a slow search never overrides a newer state. */
  private token = 0;

  constructor(map: MapLibreMap, panel: SpotPanel) {
    this.map = map;
    this.panel = panel;
    this.root = document.createElement("section");
    this.root.className = "nearby";
    this.root.setAttribute("aria-label", "Safer spots nearby");
    this.root.hidden = true;
    panel.extra.append(this.root);

    panel.onOpen((props, place) => this.onPanelOpen(props, place));
    panel.onClear(() => this.reset());
  }

  /** Re-rank for a new stay (the time controls call this, after the panel's update). */
  update(): void {
    if (this.minutes !== null && this.origin) this.rank();
  }

  private onPanelOpen(props: BlockFaceProps, place?: Place): void {
    const id = String(props.id);
    const listed = this.spots.some((s) => s.id === id);
    const isOrigin =
      this.origin !== null && String(this.origin.props.id) === id;
    if (listed || (isOrigin && this.minutes !== null)) {
      // One of the listed spots (from the list, a pin or a tap on its line), or the user's
      // own spot again: keep the list and mark which one is open.
      this.selectedId = listed ? id : null;
      this.render();
      this.drawMarkers();
      return;
    }
    if (!place) return;
    this.reset();
    this.origin = { props, place, at: this.panel.getSpot() ?? place };
    this.render();
  }

  private reset(): void {
    this.token++;
    this.origin = null;
    this.minutes = null;
    this.spots = [];
    this.selectedId = null;
    this.clearMap();
    this.root.hidden = true;
    this.root.replaceChildren();
  }

  /** Fit the map to the walking circle, wait for its tiles, then rank. */
  private search(minutes: WalkMinutes): void {
    if (!this.origin) return;
    const token = ++this.token;
    this.minutes = minutes;
    this.spots = [];
    this.selectedId = null;
    this.clearMap();
    this.render(true);

    const { lng, lat } = this.origin.place;
    const options = {
      ...this.fitOptions(),
      maxZoom: MAX_FIT_ZOOM,
      essential: true,
    };
    // Curbs are drawn (and their tiles loaded) only from RISK_MIN_ZOOM (C3). If the whole
    // walk fits only below that, show as much of it as fits there; curbs just off screen
    // are in the loaded tiles and still ranked.
    const radius = radiusMetersFor(minutes);
    const fit = this.map.cameraForBounds(
      boundsAround(lng, lat, radius),
      options,
    );
    const shrink =
      fit?.zoom !== undefined && fit.zoom < RISK_MIN_ZOOM
        ? 2 ** (fit.zoom - RISK_MIN_ZOOM)
        : 1;
    this.map.fitBounds(boundsAround(lng, lat, radius * shrink), options);
    this.map.once("idle", () => {
      if (token !== this.token) return;
      this.rank();
      this.scrollIntoPanel();
    });
    // "idle" only fires after a frame; make sure one happens even if the map didn't move.
    this.map.triggerRepaint();
  }

  /** Rank the loaded block-faces and show the result. */
  private rank(): void {
    if (!this.origin || this.minutes === null) return;
    const { start, durationHours } = this.panel.getStay();
    const { lng, lat } = this.origin.place;
    this.spots = rankNearby(
      this.loadedFeatures(),
      lng,
      lat,
      this.minutes,
      startHourOf(start),
      durationHours,
      String(this.origin.props.id),
    );
    if (
      this.selectedId !== null &&
      !this.spots.some((s) => s.id === this.selectedId)
    ) {
      this.selectedId = null;
    }
    this.render();
    this.drawMarkers();
  }

  /** Scroll the panel so the list starts at its top (on phones it's below the fold). */
  private scrollIntoPanel(): void {
    const scroller = this.root.closest<HTMLElement>(".spot-panel");
    if (!scroller) return;
    const top =
      this.root.getBoundingClientRect().top -
      scroller.getBoundingClientRect().top +
      scroller.scrollTop -
      8;
    scroller.scrollTo({ top, behavior: "smooth" });
  }

  private loadedFeatures(): RiskFeature[] {
    const layer = this.map.getLayer(RISK_LAYER_ID);
    if (!layer) return [];
    return this.map.querySourceFeatures(
      RISK_SOURCE_ID,
      layer.sourceLayer ? { sourceLayer: layer.sourceLayer } : undefined,
    );
  }

  /**
   * Keep the walking circle clear of the controls (top-left) and the spot panel (a bottom
   * sheet on phones, a card on the right on wider screens).
   */
  private fitOptions(): FitBoundsOptions {
    const w = window.innerWidth;
    const h = window.innerHeight;
    const controls = this.map
      .getContainer()
      .querySelector(".maplibregl-ctrl-top-left")
      ?.getBoundingClientRect();
    const panelBox = this.root.closest(".spot-panel")?.getBoundingClientRect();
    const sheet = w < 640;
    const padding = {
      top: Math.round((controls?.bottom ?? 0) + 10),
      left: 20,
      right: 20,
      // The bottom sheet grows once the list is in, up to 60% of the screen.
      bottom: sheet ? Math.round(Math.max(panelBox?.height ?? 0, h * 0.6)) : 20,
    };
    if (!sheet && panelBox) {
      padding.right = Math.round(w - panelBox.left + 20);
    }
    // Always leave at least 120 px of map to fit into.
    const squeezeV = padding.top + padding.bottom - (h - 120);
    if (squeezeV > 0) padding.bottom = Math.max(10, padding.bottom - squeezeV);
    const squeezeH = padding.left + padding.right - (w - 120);
    if (squeezeH > 0) padding.right = Math.max(10, padding.right - squeezeH);
    return { padding };
  }

  private select(spot: NearbySpot): void {
    const [lng, lat] = spot.labelAt;
    this.panel.open(spot.props, { lng, lat });
  }

  private render(loading = false): void {
    const origin = this.origin;
    if (!origin) {
      this.root.hidden = true;
      return;
    }
    this.root.hidden = false;
    const nodes: HTMLElement[] = [];

    const head = el("div", "nearby-head");
    head.append(
      el(
        "h3",
        "nearby-title",
        this.minutes === null
          ? "Find a safer spot nearby"
          : "Safer spots nearby",
      ),
    );
    nodes.push(head);

    const choices = el("div", "nearby-choices");
    choices.setAttribute("role", "group");
    choices.setAttribute("aria-label", "Walking time");
    choices.append(el("span", "nearby-choices-label", "Within a walk of"));
    for (const minutes of WALK_CHOICES) {
      const button = el("button", "nearby-choice", `${minutes} min`);
      button.type = "button";
      button.setAttribute("aria-pressed", String(this.minutes === minutes));
      button.addEventListener("click", () => this.search(minutes));
      choices.append(button);
    }
    nodes.push(choices);

    if (this.minutes !== null) {
      const status = el("p", "nearby-status");
      status.setAttribute("role", "status");
      nodes.push(status);
      if (loading) {
        status.textContent = `Looking within about ${this.minutes} min walk…`;
      } else {
        this.renderResults(nodes, status, origin);
      }
    }

    this.root.replaceChildren(...nodes);
  }

  private renderResults(
    nodes: HTMLElement[],
    status: HTMLElement,
    origin: Origin,
  ): void {
    const minutes = this.minutes ?? 0;
    const { start, durationHours } = this.panel.getStay();
    const here = stayRisk(origin.props, startHourOf(start), durationHours);
    const points = (p: number) => Math.round(p * 100);

    if (this.spots.length === 0) {
      status.textContent = `No other curbs with data within about ${minutes} min walk.`;
      return;
    }
    const better = this.spots.filter((s) => points(s.risk) < points(here));
    status.textContent =
      better.length === 0
        ? `Nothing within about ${minutes} min walk has a lower chance than your spot (${formatPercent(here)}). The closest of the lowest:`
        : `Your spot: ${formatPercent(here)}. Lowest chance first:`;

    if (this.selectedId !== null) {
      const back = el("button", "nearby-back", "‹ Back to your spot");
      back.type = "button";
      back.addEventListener("click", () =>
        this.panel.open(origin.props, origin.at),
      );
      nodes.push(back);
    }

    const list = el("ol", "nearby-list");
    this.spots.forEach((spot, i) => {
      const item = el("li", "nearby-item");
      const button = el("button", "nearby-pick");
      button.type = "button";
      if (spot.id === this.selectedId)
        button.setAttribute("aria-current", "true");
      button.addEventListener("click", () => this.select(spot));

      const { title, between } = describeBlockFace(spot.props);
      const num = el("span", "nearby-num", String(i + 1));
      num.setAttribute("aria-hidden", "true");
      const text = el("span", "nearby-text");
      text.append(el("span", "nearby-name", title));
      const details = [`about ${spot.walkMinutes} min walk`];
      if (between) details.unshift(between);
      if (toConfidence(spot.props.conf) === 0) details.push("rough guess");
      text.append(el("span", "nearby-meta", details.join(" · ")));

      const risk = el("span", "nearby-risk");
      const pct = el("span", "nearby-percent", formatPercent(spot.risk));
      pct.style.color = riskColor(spot.risk);
      risk.append(pct, el("span", "nearby-word", riskWord(spot.risk)));

      button.append(num, text, risk);
      item.append(button);
      list.append(item);
    });
    nodes.push(list);

    nodes.push(
      el(
        "p",
        "nearby-note",
        "Only the chance of a ticket: this doesn't yet know whether parking is allowed there. Check the signs. Walking times are rough.",
      ),
    );
  }

  private drawMarkers(): void {
    this.clearMarkers();
    this.spots.forEach((spot, i) => {
      const pin = el("button", "nearby-pin", String(i + 1));
      pin.type = "button";
      const { title } = describeBlockFace(spot.props);
      pin.setAttribute(
        "aria-label",
        `Spot ${i + 1}: ${title}, ${formatPercent(spot.risk)}`,
      );
      if (spot.id === this.selectedId) pin.classList.add("is-selected");
      pin.addEventListener("click", (e) => {
        e.stopPropagation();
        this.select(spot);
      });
      this.markers.push(
        new Marker({ element: pin, offset: PIN_OFFSETS[spot.props.side] })
          .setLngLat(spot.labelAt)
          .addTo(this.map),
      );
    });
    setNearbyHighlight(
      this.map,
      this.spots.map((s) => s.id),
    );
  }

  private clearMarkers(): void {
    for (const marker of this.markers) marker.remove();
    this.markers = [];
  }

  private clearMap(): void {
    this.clearMarkers();
    setNearbyHighlight(this.map, []);
  }
}

/** Outline the listed block-faces (under the selected spot's own outline). */
function setNearbyHighlight(map: MapLibreMap, ids: string[]): void {
  if (!map.getLayer(NEARBY_LAYER_ID)) {
    const risk = map.getLayer(RISK_LAYER_ID);
    if (!risk || ids.length === 0) return;
    const spec: LineLayerSpecification = {
      id: NEARBY_LAYER_ID,
      type: "line",
      source: risk.source,
      filter: ["in", ["get", "id"], ["literal", []]],
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": INK,
        "line-opacity": 0.6,
        "line-width": [
          "interpolate",
          ["exponential", 1.6],
          ["zoom"],
          12,
          5,
          15,
          9,
          18,
          20,
        ],
      },
    };
    if (risk.sourceLayer) spec["source-layer"] = risk.sourceLayer;
    const below = map.getLayer(RISK_CASING_LAYER_ID)
      ? RISK_CASING_LAYER_ID
      : RISK_LAYER_ID;
    map.addLayer(spec, below);
  }
  map.setFilter(NEARBY_LAYER_ID, ["in", ["get", "id"], ["literal", ids]]);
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
