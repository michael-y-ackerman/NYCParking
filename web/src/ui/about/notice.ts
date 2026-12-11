// Remembers whether the user has closed the first-use notice. Stored in localStorage on the
// user's device only. If storage is blocked (e.g. some private modes), the notice just shows
// again next visit; nothing breaks.

export const NOTICE_KEY = "nycparking.noticeDismissed";

type MaybeStorage = Pick<Storage, "getItem" | "setItem"> | null | undefined;

function defaultStorage(): MaybeStorage {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

/** True until the user has dismissed the notice on this device. */
export function shouldShowNotice(
  storage: MaybeStorage = defaultStorage(),
): boolean {
  try {
    return storage?.getItem(NOTICE_KEY) !== "1";
  } catch {
    return true;
  }
}

export function dismissNotice(storage: MaybeStorage = defaultStorage()): void {
  try {
    storage?.setItem(NOTICE_KEY, "1");
  } catch {
    // Storage full or blocked: the notice will show again next time. That's fine.
  }
}
