import { describe, expect, it } from "vitest";
import {
  addProject,
  loadProjects,
  projectKey,
  removeProject,
  SAVED_PROJECTS_KEY,
  type KeyValueStore,
} from "./savedProjects";
import type { SavedProject } from "../types/savedProject";

function memoryStore(initial: Record<string, string> = {}): KeyValueStore {
  const data = { ...initial };
  return {
    getItem: (k) => data[k] ?? null,
    setItem: (k, v) => {
      data[k] = v;
    },
  };
}

const github: SavedProject = {
  source: "github",
  accountId: "gh-1",
  repo: {
    id: 1,
    name: "app",
    fullName: "acme/app",
    private: false,
    cloneUrl: "https://github.com/acme/app.git",
    defaultBranch: "main",
  },
  addedAt: "2026-01-01T00:00:00Z",
};
const local: SavedProject = {
  source: "local",
  path: "/Users/me/code/trainer",
  name: "trainer",
  addedAt: "2026-01-02T00:00:00Z",
};

describe("saved projects", () => {
  it("starts empty and survives corrupt storage", () => {
    expect(loadProjects(memoryStore())).toEqual([]);
    expect(loadProjects(memoryStore({ [SAVED_PROJECTS_KEY]: "{nope" }))).toEqual([]);
  });

  it("drops entries that are not projects", () => {
    const store = memoryStore({ [SAVED_PROJECTS_KEY]: JSON.stringify([github, { source: "x" }, 3]) });
    expect(loadProjects(store)).toEqual([github]);
  });

  it("adds projects in order and persists them", () => {
    const store = memoryStore();
    addProject(store, github);
    addProject(store, local);
    expect(loadProjects(store).map(projectKey)).toEqual(["gh-1/acme/app", "local//Users/me/code/trainer"]);
  });

  it("ignores a project that is already saved", () => {
    const store = memoryStore();
    addProject(store, github);
    expect(addProject(store, { ...github, addedAt: "later" })).toHaveLength(1);
  });

  it("removes a project by key and keeps the rest", () => {
    const store = memoryStore();
    addProject(store, github);
    addProject(store, local);
    expect(removeProject(store, projectKey(github))).toEqual([local]);
    expect(loadProjects(store)).toEqual([local]);
  });
});
