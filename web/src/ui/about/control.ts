// "About" button (top-right) that opens a dialog with the disclaimer, credits and privacy
// note, plus a one-line notice (bottom-left) shown until the user closes it.
// The notice sits bottom-left so it never covers MapLibre's attribution (bottom-right).

import type { IControl, Map as MapLibreMap } from "maplibre-gl";
import {
  ABOUT_TITLE,
  CREDITS,
  CREDITS_FOOTNOTE,
  CREDITS_HEADING,
  DISCLAIMER,
  DISCLAIMER_HEADING,
  NOTICE_TEXT,
  PRIVACY,
  PRIVACY_HEADING,
  type Link,
} from "./content";
import { APP_NAME, brandMarkSvg, TAGLINE } from "../brand";
import { dismissNotice, shouldShowNotice } from "./notice";
import "./about.css";

/** Adds the About button and, on first use, the disclaimer notice. */
export function addAbout(map: MapLibreMap): void {
  const dialog = new AboutDialog();
  map.addControl(new AboutButton(dialog), "top-right");
  if (shouldShowNotice()) {
    map.addControl(new NoticeControl(dialog), "bottom-left");
  }
}

class AboutDialog {
  private node?: HTMLDialogElement;
  private readonly onClose: Array<() => void> = [];

  open(): void {
    this.node ??= this.build();
    if (!this.node.open) this.node.showModal();
  }

  /** Runs `fn` each time the dialog closes. */
  whenClosed(fn: () => void): void {
    this.onClose.push(fn);
  }

  private build(): HTMLDialogElement {
    const dialog = el("dialog", "about-dialog");
    dialog.setAttribute("aria-labelledby", "about-title");

    const body = el("div", "about-body");
    const title = el("h2", "about-title", ABOUT_TITLE);
    title.id = "about-title";
    const brand = el("div", "about-brand");
    brand.insertAdjacentHTML("afterbegin", brandMarkSvg(48));
    const names = el("div", "");
    names.append(title, el("p", "about-tagline", TAGLINE));
    brand.append(names);

    const credits = el("ul", "about-credits");
    for (const c of CREDITS) {
      const item = el("li", "", `${c.what}: `);
      item.append(link(c.source));
      if (c.note) item.append(` ${c.note}`);
      credits.append(item);
    }

    const close = el("button", "about-close", "Close");
    close.type = "button";
    close.addEventListener("click", () => dialog.close());

    body.append(
      brand,
      el("h3", "", DISCLAIMER_HEADING),
      ...DISCLAIMER.map((p) => el("p", "", p)),
      el("h3", "", CREDITS_HEADING),
      credits,
      el("p", "about-small", CREDITS_FOOTNOTE),
      el("h3", "", PRIVACY_HEADING),
      ...PRIVACY.map((p) => el("p", "", p)),
      close,
    );
    dialog.append(body);

    // A click outside the content (on the dimmed backdrop) closes it, like Escape does.
    dialog.addEventListener("click", (e) => {
      if (e.target === dialog) dialog.close();
    });
    dialog.addEventListener("close", () => this.onClose.forEach((fn) => fn()));

    document.body.append(dialog);
    return dialog;
  }
}

class AboutButton implements IControl {
  private readonly root: HTMLElement;

  constructor(dialog: AboutDialog) {
    this.root = el("div", "maplibregl-ctrl about-ctrl");
    // The app's mark and name, which open About (W31). Named "About Curbcast"; on phones
    // only the mark shows.
    const button = el("button", "about-button");
    button.type = "button";
    button.insertAdjacentHTML("afterbegin", brandMarkSvg(28));
    button.append(
      el("span", "about-button-sr", "About "),
      el("span", "about-wordmark", APP_NAME),
    );
    button.setAttribute("aria-haspopup", "dialog");
    button.addEventListener("click", () => dialog.open());
    this.root.append(button);
  }

  onAdd(): HTMLElement {
    return this.root;
  }

  onRemove(): void {
    this.root.remove();
  }
}

class NoticeControl implements IControl {
  private readonly root: HTMLElement;

  constructor(dialog: AboutDialog) {
    this.root = el("div", "maplibregl-ctrl about-notice");
    this.root.setAttribute("role", "note");

    const text = el("span", "about-notice-text", `${NOTICE_TEXT} `);
    const more = el("button", "about-notice-more", "Learn more");
    more.type = "button";
    more.addEventListener("click", () => dialog.open());
    text.append(more);

    const ok = el("button", "about-notice-ok", "Got it");
    ok.type = "button";
    ok.addEventListener("click", () => this.dismiss());

    // Reading the full About counts as seeing the notice.
    dialog.whenClosed(() => this.dismiss());

    this.root.append(text, ok);
  }

  onAdd(): HTMLElement {
    return this.root;
  }

  onRemove(): void {
    this.root.remove();
  }

  private dismiss(): void {
    dismissNotice();
    this.root.remove();
  }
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

function link({ text, href }: Link): HTMLAnchorElement {
  const a = el("a", "", text);
  a.href = href;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  return a;
}
