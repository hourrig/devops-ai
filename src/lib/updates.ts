import type { KeyValueStore } from "./savedProjects";

// The version the user chose to skip. A newer release is offered again.
export const SKIPPED_VERSION_KEY = "hourrig_skipped_update";

export function getSkippedVersion(store: KeyValueStore): string | null {
  try {
    return store.getItem(SKIPPED_VERSION_KEY);
  } catch {
    return null;
  }
}

export function skipVersion(store: KeyValueStore, version: string): void {
  try {
    store.setItem(SKIPPED_VERSION_KEY, version);
  } catch {
    /* storage unavailable: the prompt simply returns next launch */
  }
}

// The launch check stays quiet for a skipped version; a manual check from
// Settings always shows what is available.
export function shouldPrompt(version: string, skipped: string | null, manual: boolean): boolean {
  return manual || version !== skipped;
}

// 0-100, or null while the download size is unknown.
export function downloadPercent(downloaded: number, total: number | null): number | null {
  if (!total || total <= 0) return null;
  return Math.min(100, Math.round((downloaded / total) * 100));
}
