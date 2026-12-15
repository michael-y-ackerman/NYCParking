// Map control with an address search box and a "use my location" button.
// Picking a place flies the map there, drops a pin, and calls onPick.

import { Marker, type IControl, type Map as MapLibreMap } from "maplibre-gl";
import {
  MIN_QUERY_LENGTH,
  searchAddresses,
  type SearchResult,
} from "./geosearch";
import { isInside, locateUser, LocateError, type Bounds } from "./locate";
import { ACCENT } from "../tokens";
import "./search.css";

export interface PickedPlace {
  lng: number;
  lat: number;
  /** The address the user chose, or "Your location". */
  label: string;
  source: "search" | "location";
  /** For a searched address, the street it's on (so the panel can prefer that curb). */
  street?: string;
}

export interface SearchControlOptions {
  /** Area the app covers. Locations outside it get a message instead of a fly-to. */
  bounds: Bounds;
  /** Called after the map moves to a picked place (e.g. to open the spot panel). */
  onPick?: (place: PickedPlace) => void;
  /** Zoom to use when flying to a place. */
  zoom?: number;
}

const DEBOUNCE_MS = 250;
/** How long a status message (e.g. "outside NYC") stays before it fades away. */
const STATUS_MS = 6000;

let nextId = 0;

export class SearchControl implements IControl {
  private map?: MapLibreMap;
  private readonly options: SearchControlOptions;
  private readonly root: HTMLElement;
  private readonly input: HTMLInputElement;
  private readonly list: HTMLUListElement;
  private readonly locateButton: HTMLButtonElement;
  private readonly status: HTMLElement;
  private readonly marker: Marker;

  private results: SearchResult[] = [];
  /** The text `results` were fetched for, so Enter never picks results for older text. */
  private resultsFor = "";
  private active = -1;
  private timer?: ReturnType<typeof setTimeout>;
  private statusTimer?: ReturnType<typeof setTimeout>;
  private request?: AbortController;

  constructor(options: SearchControlOptions) {
    this.options = options;
    const id = `search-${nextId++}`;

    this.root = el("div", "maplibregl-ctrl search-ctrl");
    const form = el("form", "search-form");
    form.setAttribute("role", "search");

    this.input = el("input", "search-input");
    Object.assign(this.input, {
      type: "search",
      placeholder: "Search an NYC address",
      autocomplete: "off",
      spellcheck: false,
    });
    this.input.setAttribute("aria-label", "Search an NYC address");
    this.input.setAttribute("role", "combobox");
    this.input.setAttribute("aria-autocomplete", "list");
    this.input.setAttribute("aria-expanded", "false");
    this.input.setAttribute("aria-controls", `${id}-list`);

    this.locateButton = el("button", "search-locate");
    this.locateButton.type = "button";
    this.locateButton.title = "Use my location";
    this.locateButton.setAttribute("aria-label", "Use my location");
    this.locateButton.innerHTML = LOCATE_ICON;

    this.list = el("ul", "search-results");
    this.list.id = `${id}-list`;
    this.list.setAttribute("role", "listbox");
    this.list.hidden = true;

    this.status = el("div", "search-status");
    this.status.setAttribute("role", "status");
    this.status.hidden = true;

    form.append(this.input, this.locateButton);
    this.root.append(form, this.list, this.status);

    this.marker = new Marker({ color: ACCENT });

    this.input.addEventListener("input", () => this.onInput());
    this.input.addEventListener("keydown", (e) => this.onKeyDown(e));
    this.input.addEventListener("blur", () => {
      // Let a click on a result land before the list disappears.
      setTimeout(() => this.closeList(), 150);
    });
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      void this.submit();
    });
    this.list.addEventListener("mousedown", (e) => e.preventDefault());
    this.list.addEventListener("click", (e) => {
      const item = (e.target as HTMLElement).closest("li");
      if (item) this.choose(Number(item.dataset.index));
    });
    this.locateButton.addEventListener("click", () => void this.locate());
  }

  onAdd(map: MapLibreMap): HTMLElement {
    this.map = map;
    return this.root;
  }

  onRemove(): void {
    clearTimeout(this.timer);
    clearTimeout(this.statusTimer);
    this.request?.abort();
    this.marker.remove();
    this.root.remove();
    this.map = undefined;
  }

  private onInput(): void {
    clearTimeout(this.timer);
    this.request?.abort();
    this.setStatus("");
    if (this.input.value.trim().length < MIN_QUERY_LENGTH) {
      this.showResults([]);
      return;
    }
    this.timer = setTimeout(() => void this.runSearch(), DEBOUNCE_MS);
  }

  /** Fetches suggestions for the current text. Returns them, or [] if superseded or failed. */
  private async runSearch(): Promise<SearchResult[]> {
    this.request?.abort();
    const request = new AbortController();
    this.request = request;
    try {
      const text = this.input.value;
      const results = await searchAddresses(text, request.signal);
      if (request.signal.aborted) return [];
      this.showResults(results);
      this.resultsFor = text;
      if (results.length === 0) this.setStatus("No NYC addresses match.");
      return results;
    } catch (err) {
      if (request.signal.aborted) return [];
      console.error(err);
      this.showResults([]);
      this.setStatus("Address search isn't responding. Try again shortly.");
      return [];
    }
  }

  /** Enter: pick the highlighted result, or the top one (searching first if needed). */
  private async submit(): Promise<void> {
    if (this.active >= 0) {
      this.choose(this.active);
      return;
    }
    clearTimeout(this.timer);
    const fresh =
      this.results.length > 0 && this.resultsFor === this.input.value;
    const results = fresh ? this.results : await this.runSearch();
    if (results.length > 0) this.choose(0);
  }

  private onKeyDown(e: KeyboardEvent): void {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      if (this.results.length === 0) return;
      e.preventDefault();
      const step = e.key === "ArrowDown" ? 1 : -1;
      const n = this.results.length;
      this.highlight((this.active + step + n) % n);
    } else if (e.key === "Escape") {
      if (!this.list.hidden) {
        e.preventDefault();
        this.closeList();
      }
    }
  }

  private showResults(results: SearchResult[]): void {
    this.results = results;
    this.resultsFor = "";
    this.active = -1;
    this.list.replaceChildren(
      ...results.map((r, i) => {
        const item = el("li", "search-result");
        item.id = `${this.list.id}-${i}`;
        item.dataset.index = String(i);
        item.setAttribute("role", "option");
        item.setAttribute("aria-selected", "false");
        item.textContent = r.label;
        return item;
      }),
    );
    const open = results.length > 0;
    this.list.hidden = !open;
    this.input.setAttribute("aria-expanded", String(open));
    this.input.removeAttribute("aria-activedescendant");
  }

  private highlight(index: number): void {
    this.active = index;
    this.list.querySelectorAll("li").forEach((item, i) => {
      item.setAttribute("aria-selected", String(i === index));
    });
    const item = this.list.children[index] as HTMLElement | undefined;
    if (item) {
      this.input.setAttribute("aria-activedescendant", item.id);
      item.scrollIntoView({ block: "nearest" });
    }
  }

  private closeList(): void {
    this.list.hidden = true;
    this.active = -1;
    this.input.setAttribute("aria-expanded", "false");
    this.input.removeAttribute("aria-activedescendant");
  }

  private choose(index: number): void {
    const result = this.results[index];
    if (!result) return;
    this.input.value = result.label;
    this.closeList();
    this.input.blur();
    this.goTo({ ...result, source: "search" });
  }

  private async locate(): Promise<void> {
    this.setStatus("Finding your location…");
    this.locateButton.disabled = true;
    try {
      const pos = await locateUser();
      if (!isInside(this.options.bounds, pos.lng, pos.lat)) {
        this.setStatus(
          "You seem to be outside New York City. Search for an NYC address instead.",
        );
        return;
      }
      this.setStatus("");
      this.input.value = "";
      this.showResults([]);
      this.goTo({
        lng: pos.lng,
        lat: pos.lat,
        label: "Your location",
        source: "location",
      });
    } catch (err) {
      this.setStatus(
        err instanceof LocateError
          ? err.message
          : "Couldn't get your location. Search for an address instead.",
      );
    } finally {
      this.locateButton.disabled = false;
    }
  }

  // Search covers all of NYC (decided 2026-12-11). When the picked spot has no risk data,
  // onPick (the spot panel) says "No data here yet" (W8).
  private goTo(place: PickedPlace): void {
    const map = this.map;
    if (!map) return;
    this.marker.setLngLat([place.lng, place.lat]).addTo(map);
    map.flyTo({
      center: [place.lng, place.lat],
      zoom: Math.max(map.getZoom(), this.options.zoom ?? 17),
      essential: true,
    });
    this.options.onPick?.(place);
  }

  /** Shows a message under the search box. It clears itself after a few seconds. */
  private setStatus(message: string): void {
    clearTimeout(this.statusTimer);
    this.status.textContent = message;
    this.status.hidden = message === "";
    if (message !== "") {
      this.statusTimer = setTimeout(() => this.setStatus(""), STATUS_MS);
    }
  }
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  return node;
}

// Crosshair icon, drawn in the button's text color.
const LOCATE_ICON = `<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/></svg>`;
