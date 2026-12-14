// The app's name and mark (W31). The same drawing is public/icons/icon.svg and
// public/favicon.svg; change them together.

export const APP_NAME = "Curbcast";
export const TAGLINE = "The ticket forecast for New York curbs";

/**
 * The mark: a white map pin over a curb drawn in the map's risk colors, on an ink square.
 * Decorative (aria-hidden): wherever it's shown, text next to it names the app.
 */
export function brandMarkSvg(size: number): string {
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="${size}" height="${size}" aria-hidden="true" focusable="false">` +
    '<defs><linearGradient id="brand-curb" x1="0" x2="1">' +
    '<stop offset="0" stop-color="#1a9850"/><stop offset=".5" stop-color="#fdae61"/>' +
    '<stop offset="1" stop-color="#e0442b"/></linearGradient></defs>' +
    '<rect width="512" height="512" rx="112" fill="#17202c"/>' +
    '<path d="M256 352 180.7 265.8A100 100 0 1 1 331.3 265.8Z" fill="#fff"/>' +
    '<circle cx="256" cy="200" r="40" fill="#17202c"/>' +
    '<rect x="148" y="374" width="216" height="30" rx="15" fill="url(#brand-curb)"/>' +
    "</svg>"
  );
}
