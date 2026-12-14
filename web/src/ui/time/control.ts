// Map control for choosing when you're parking: "Now" or "Later" (a day and hour), plus how
// long you're staying. Native <select> menus, so phones show their own pickers.
//
// Other code reads the choice with getSelection() and listens with onChange(). The map's risk
// layer and the spot panel both use the whole stay (startHour + stayHours).

import type { IControl } from "maplibre-gl";
import {
  getHolidays,
  loadHolidays,
  suspensionsDuring,
  suspensionText,
} from "../../holidays";
import { HOURS_PER_WEEK } from "../../risk";
import {
  dayOptions,
  formatHourOfDay,
  formatHourOfWeek,
  formatStay,
  nearestStay,
  selectionChanged,
  STAY_OPTIONS,
  TimeState,
  type TimeMode,
  type TimeSelection,
} from "./selection";
import { START_REQUEST_EVENT, type RequestedStart } from "./request";
import "./time.css";

export type TimeListener = (selection: TimeSelection) => void;

export interface TimeControlOptions {
  /** Called whenever the selection changes (also when "now" rolls over to a new hour). */
  onChange?: TimeListener;
  /** Clock override, for tests. */
  clock?: () => Date;
}

/** How often "now" checks whether the NYC hour has changed. */
const TICK_MS = 30_000;

let nextId = 0;

export class TimeControl implements IControl {
  private readonly state: TimeState;
  private readonly listeners = new Set<TimeListener>();
  private last: TimeSelection;
  private readonly clock: () => Date;
  private timer?: ReturnType<typeof setInterval>;

  private readonly root: HTMLElement;
  private readonly nowButton: HTMLButtonElement;
  private readonly laterButton: HTMLButtonElement;
  private readonly laterRow: HTMLElement;
  private readonly daySelect: HTMLSelectElement;
  private readonly hourSelect: HTMLSelectElement;
  private readonly staySelect: HTMLSelectElement;
  /** "Street cleaning suspended today" for the chosen stay (W20). */
  private readonly holidayNote: HTMLElement;

  constructor(options: TimeControlOptions = {}) {
    this.clock = options.clock ?? (() => new Date());
    this.state = new TimeState(this.clock);
    if (options.onChange) this.listeners.add(options.onChange);
    const id = `time-${nextId++}`;

    this.root = el("div", "maplibregl-ctrl time-ctrl");
    this.root.setAttribute("role", "group");
    this.root.setAttribute("aria-label", "When you're parking");

    const mainRow = el("div", "time-row");
    const modes = el("div", "time-modes");
    this.nowButton = modeButton("Now");
    this.laterButton = modeButton("Later");
    modes.append(this.nowButton, this.laterButton);

    const stayLabel = el("label", "time-stay");
    stayLabel.htmlFor = `${id}-stay`;
    stayLabel.textContent = "for";
    this.staySelect = el("select", "time-select");
    this.staySelect.id = `${id}-stay`;
    this.staySelect.setAttribute("aria-label", "How long you're staying");
    this.staySelect.append(
      ...STAY_OPTIONS.map((h) => option(String(h), formatStay(h))),
    );
    mainRow.append(modes, stayLabel, this.staySelect);

    this.laterRow = el("div", "time-row");
    this.daySelect = el("select", "time-select");
    this.daySelect.setAttribute("aria-label", "Day");
    this.hourSelect = el("select", "time-select");
    this.hourSelect.setAttribute("aria-label", "Arrival time");
    this.hourSelect.append(
      ...Array.from({ length: 24 }, (_, h) =>
        option(String(h), formatHourOfDay(h)),
      ),
    );
    this.laterRow.append(this.daySelect, this.hourSelect);

    this.holidayNote = el("div", "time-holiday");
    this.holidayNote.setAttribute("role", "status");

    this.root.append(mainRow, this.laterRow, this.holidayNote);

    this.nowButton.addEventListener("click", () => this.setMode("now"));
    this.laterButton.addEventListener("click", () => this.setMode("later"));
    this.daySelect.addEventListener("change", () => {
      this.state.laterDay = Number(this.daySelect.value);
      this.update();
    });
    this.hourSelect.addEventListener("change", () => {
      this.state.laterHour = Number(this.hourSelect.value);
      this.update();
    });
    this.staySelect.addEventListener("change", () => {
      this.state.stayHours = Number(this.staySelect.value);
      this.update();
    });

    this.last = this.state.selection();
    this.render();
    void loadHolidays().then(() => this.render());
  }

  /** The current choice: start hour-of-week (NYC time) and stay length in hours. */
  getSelection(): TimeSelection {
    return this.state.selection();
  }

  /**
   * Set the choice from outside (W29: a share link or bookmark). A start hour means "later"
   * at that day and hour; a stay length snaps to the nearest one the menu offers.
   */
  setSelection(choice: { start?: number | "now"; stayHours?: number }): void {
    if (choice.start === "now") this.state.mode = "now";
    else if (choice.start !== undefined) {
      const hour =
        ((Math.round(choice.start) % HOURS_PER_WEEK) + HOURS_PER_WEEK) %
        HOURS_PER_WEEK;
      this.state.mode = "later";
      this.state.laterDay = Math.floor(hour / 24);
      this.state.laterHour = hour % 24;
    }
    if (choice.stayHours !== undefined) {
      this.state.stayHours = nearestStay(choice.stayHours);
    }
    this.update();
  }

  /** Listen for changes. Returns a function that stops listening. */
  onChange(listener: TimeListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  onAdd(): HTMLElement {
    // "Now" moves with the clock; recheck regularly so the map follows the hour.
    this.timer = setInterval(() => this.update(), TICK_MS);
    document.addEventListener(START_REQUEST_EVENT, this.onStartRequest);
    return this.root;
  }

  onRemove(): void {
    clearInterval(this.timer);
    document.removeEventListener(START_REQUEST_EVENT, this.onStartRequest);
    this.root.remove();
  }

  private readonly onStartRequest = (event: Event): void => {
    const { detail } = event as CustomEvent<RequestedStart>;
    this.setSelection({ start: detail });
  };

  private setMode(mode: TimeMode): void {
    this.state.mode = mode;
    this.update();
    if (mode === "later") this.daySelect.focus();
  }

  /** Redraw, and tell listeners if the selection changed. */
  private update(): void {
    this.render();
    const current = this.state.selection();
    if (!selectionChanged(this.last, current)) return;
    this.last = current;
    for (const listener of this.listeners) listener(current);
  }

  private render(): void {
    const { mode, laterDay, laterHour, stayHours } = this.state;
    const nowHour = this.state.nowHour();
    const later = mode === "later";

    this.nowButton.setAttribute("aria-pressed", String(!later));
    this.laterButton.setAttribute("aria-pressed", String(later));
    this.nowButton.title = `Right now (${formatHourOfWeek(nowHour)}, NYC time)`;
    this.laterRow.hidden = !later;

    // Day labels ("Today", "Tomorrow") depend on the date, so rebuild them as it changes.
    const days = dayOptions(nowHour);
    const dayKey = days.map((d) => d.label).join();
    if (this.daySelect.dataset.key !== dayKey) {
      this.daySelect.replaceChildren(
        ...days.map((d) => option(String(d.day), d.label)),
      );
      this.daySelect.dataset.key = dayKey;
    }
    this.daySelect.value = String(laterDay);
    this.hourSelect.value = String(laterHour);
    this.staySelect.value = String(stayHours);
    this.renderHolidays();
  }

  private renderHolidays(): void {
    const now = this.clock();
    const { startHour, stayHours } = this.state.selection();
    const text = suspensionsDuring(getHolidays(), now, startHour, stayHours)
      .map((s) => suspensionText(s, now))
      .join(" ");
    this.holidayNote.hidden = text === "";
    // Only on a change, so screen readers don't repeat it every tick.
    if (this.holidayNote.textContent !== text) {
      this.holidayNote.textContent = text;
    }
  }
}

function modeButton(text: string): HTMLButtonElement {
  const button = el("button", "time-mode");
  button.type = "button";
  button.textContent = text;
  return button;
}

function option(value: string, text: string): HTMLOptionElement {
  const node = document.createElement("option");
  node.value = value;
  node.textContent = text;
  return node;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  return node;
}
