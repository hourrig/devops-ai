import type { SavedProject } from "../types/savedProject";

// The Projects list: repos and folders the user explicitly added. Stored in
// localStorage; every function takes the storage so it can be tested in memory.
export const SAVED_PROJECTS_KEY = "hourrig_projects";

export type KeyValueStore = Pick<Storage, "getItem" | "setItem">;

// Identifies a project across sources. Matches `repoKey` for GitHub projects
// (`<account id>/<owner>/<repo>`) so a project and its rental share one key.
export function projectKey(project: SavedProject): string {
  if (project.source === "github") return `${project.accountId}/${project.repo.fullName}`;
  return project.source === "local" ? `local/${project.path}` : `llm/${project.id}`;
}

export function projectName(project: SavedProject): string {
  return project.source === "github" ? project.repo.fullName : project.name;
}

function isSavedProject(value: unknown): value is SavedProject {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  if (v.source === "github") return typeof v.accountId === "string" && typeof v.repo === "object" && v.repo !== null;
  if (v.source === "llm") return typeof v.id === "string" && typeof v.name === "string";
  if (v.source === "local") return typeof v.path === "string" && typeof v.name === "string";
  return false;
}

export function loadProjects(store: KeyValueStore): SavedProject[] {
  try {
    const parsed: unknown = JSON.parse(store.getItem(SAVED_PROJECTS_KEY) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter(isSavedProject) : [];
  } catch {
    return [];
  }
}

function save(store: KeyValueStore, projects: SavedProject[]): SavedProject[] {
  try {
    store.setItem(SAVED_PROJECTS_KEY, JSON.stringify(projects));
  } catch {
    /* storage unavailable: the caller still gets the in-memory list */
  }
  return projects;
}

// Adding a project that is already saved leaves the list unchanged.
export function addProject(store: KeyValueStore, project: SavedProject): SavedProject[] {
  const current = loadProjects(store);
  const key = projectKey(project);
  if (current.some((p) => projectKey(p) === key)) return current;
  return save(store, [...current, project]);
}

export function removeProject(store: KeyValueStore, key: string): SavedProject[] {
  return save(
    store,
    loadProjects(store).filter((p) => projectKey(p) !== key),
  );
}
