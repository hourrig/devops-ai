import type { GithubRepo } from "./github";

export type ProjectSource = "github" | "gitlab" | "bitbucket" | "local";

export interface SavedGithubProject {
  source: "github";
  accountId: string;
  repo: GithubRepo;
}

export interface SavedLocalProject {
  source: "local";
  // Absolute path of the folder on this machine.
  path: string;
  name: string;
}

// GitLab and Bitbucket projects are listed in the type so saved data stays
// forward compatible, but nothing can add them until the backend supports them.
export type SavedProject = (SavedGithubProject | SavedLocalProject) & { addedAt: string };

export const SOURCE_LABELS: Record<ProjectSource, string> = {
  github: "GitHub",
  gitlab: "GitLab",
  bitbucket: "Bitbucket",
  local: "Local",
};
