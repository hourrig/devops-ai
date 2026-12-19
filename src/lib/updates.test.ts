import { describe, expect, it } from "vitest";
import type { KeyValueStore } from "./savedProjects";
import { downloadPercent, getSkippedVersion, shouldPrompt, skipVersion } from "./updates";

function memoryStore(): KeyValueStore {
  const data: Record<string, string> = {};
  return {
    getItem: (k) => data[k] ?? null,
    setItem: (k, v) => {
      data[k] = v;
    },
  };
}

describe("skipped update versions", () => {
  it("remembers the skipped version", () => {
    const store = memoryStore();
    expect(getSkippedVersion(store)).toBeNull();
    skipVersion(store, "0.2.0");
    expect(getSkippedVersion(store)).toBe("0.2.0");
  });

  it("stays quiet at launch for the skipped version only", () => {
    expect(shouldPrompt("0.2.0", "0.2.0", false)).toBe(false);
    expect(shouldPrompt("0.3.0", "0.2.0", false)).toBe(true);
    expect(shouldPrompt("0.2.0", null, false)).toBe(true);
  });

  it("always shows the update on a manual check", () => {
    expect(shouldPrompt("0.2.0", "0.2.0", true)).toBe(true);
  });
});

describe("downloadPercent", () => {
  it("is unknown until the size is known", () => {
    expect(downloadPercent(100, null)).toBeNull();
    expect(downloadPercent(100, 0)).toBeNull();
  });

  it("rounds and never exceeds 100", () => {
    expect(downloadPercent(1, 3)).toBe(33);
    expect(downloadPercent(5, 4)).toBe(100);
  });
});
