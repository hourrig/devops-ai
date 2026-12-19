// Tiny cross-component signals so lists that fetched accounts on mount
// (sidebar, account picker) refresh after the Settings modal changes them.
export const CLOUD_ACCOUNTS_CHANGED = "hourrig:cloud-accounts";
export const GITHUB_ACCOUNTS_CHANGED = "hourrig:github-accounts";

export function emit(name: string): void {
  window.dispatchEvent(new Event(name));
}
export const SAVED_PROJECTS_CHANGED = "hourrig:saved-projects";
