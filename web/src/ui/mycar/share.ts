// Sharing a link (W29): the phone's share sheet where there is one, else the clipboard.

export type ShareResult = "shared" | "copied" | "failed";

export async function shareLink(
  url: string,
  title: string,
): Promise<ShareResult> {
  if (typeof navigator.share === "function") {
    try {
      await navigator.share({ title, url });
      return "shared";
    } catch (error) {
      // The user closed the share sheet: that's an answer, not a failure.
      if (error instanceof DOMException && error.name === "AbortError") {
        return "shared";
      }
    }
  }
  try {
    await navigator.clipboard.writeText(url);
    return "copied";
  } catch {
    return "failed";
  }
}
