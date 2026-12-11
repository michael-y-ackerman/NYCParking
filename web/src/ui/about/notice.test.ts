import { describe, expect, it } from "vitest";
import { dismissNotice, NOTICE_KEY, shouldShowNotice } from "./notice";

function memoryStorage(): Pick<Storage, "getItem" | "setItem"> {
  const data = new Map<string, string>();
  return {
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v),
  };
}

const blocked: Pick<Storage, "getItem" | "setItem"> = {
  getItem: () => {
    throw new Error("SecurityError");
  },
  setItem: () => {
    throw new Error("QuotaExceededError");
  },
};

describe("first-use notice", () => {
  it("shows until dismissed, then stays hidden", () => {
    const storage = memoryStorage();
    expect(shouldShowNotice(storage)).toBe(true);
    dismissNotice(storage);
    expect(storage.getItem(NOTICE_KEY)).toBe("1");
    expect(shouldShowNotice(storage)).toBe(false);
  });

  it("still works when storage is missing or blocked", () => {
    expect(shouldShowNotice(undefined)).toBe(true);
    expect(shouldShowNotice(blocked)).toBe(true);
    expect(() => dismissNotice(blocked)).not.toThrow();
    expect(() => dismissNotice(null)).not.toThrow();
  });
});
