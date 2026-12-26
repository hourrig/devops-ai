import type { GithubRepo } from "./github";

export type ProjectSource = "github" | "gitlab" | "bitbucket" | "local" | "llm";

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

// A model deployed behind a REST API. There's no code to import: just a name.
export interface SavedLlmProject {
  source: "llm";
  id: string;
  name: string;
}

// GitLab and Bitbucket projects are listed in the type so saved data stays
// forward compatible, but nothing can add them until the backend supports them.
export type SavedProject = (SavedGithubProject | SavedLocalProject | SavedLlmProject) & { addedAt: string };

export const SOURCE_LABELS: Record<ProjectSource, string> = {
  github: "GitHub",
  gitlab: "GitLab",
  bitbucket: "Bitbucket",
  local: "Local",
  llm: "LLM API",
};
