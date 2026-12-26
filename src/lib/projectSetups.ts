// Each project's setup form, kept across app restarts. Passwords and tokens are
// never written here: they stay in memory until the app closes.
import type { SetupDraft } from "../state/rentalReducer";
import type { KeyValueStore } from "./savedProjects";

export const PROJECT_SETUPS_KEY = "hourrig_project_setups";

function withoutSecrets(draft: SetupDraft): SetupDraft {
  return { ...draft, vmPassword: "", gpuSettings: { ...draft.gpuSettings, hfToken: "" } };
}

export function saveProjectSetups(store: KeyValueStore, drafts: Record<string, SetupDraft>): void {
  const safe = Object.fromEntries(
    Object.entries(drafts).map(([key, draft]) => [key, withoutSecrets(draft)]),
  );
  try {
    store.setItem(PROJECT_SETUPS_KEY, JSON.stringify(safe));
  } catch {
    /* storage unavailable: setups last until the app closes */
  }
}

/** Saved setups; anything a stored entry lacks comes from `defaults`. */
export function loadProjectSetups(
  store: KeyValueStore,
  defaults: SetupDraft,
): Record<string, SetupDraft> {
  try {
    const parsed: unknown = JSON.parse(store.getItem(PROJECT_SETUPS_KEY) ?? "{}");
    if (typeof parsed !== "object" || parsed === null) return {};
    return Object.fromEntries(
      Object.entries(parsed as Record<string, Partial<SetupDraft>>).map(([key, saved]) => [
        key,
        {
          ...defaults,
          ...saved,
          gpuSettings: { ...defaults.gpuSettings, ...saved?.gpuSettings },
        },
      ]),
    );
  } catch {
    return {};
  }
}
