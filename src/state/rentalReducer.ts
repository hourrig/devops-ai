import type { ApiType } from "../lib/llm";
import { INITIAL_GPU_SETTINGS, type GpuSettings } from "../lib/gpu";
import {
  recommendedIdes,
  type Ide,
  type ProjectKind,
  type ToolRequirement,
} from "../types/project";
import { RentalStatus, type LocalProjectSelection, type Rental } from "../types/rental";
import type { GithubRepo } from "../types/github";

export interface SelectedGithubRepo {
  accountId: string;
  repo: GithubRepo;
}

export type SidebarTab = "repos" | "rentals";

// Identifies a repo across GitHub accounts — the key tying a sidebar entry,
// its setup draft and its rental together.
export function repoKey(accountId: string, fullName: string): string {
  return `${accountId}/${fullName}`;
}

export function localKey(path: string): string {
  return `local/${path}`;
}

export function llmKey(id: string): string {
  return `llm/${id}`;
}

export function rentalRepoKey(rental: Rental): string | null {
  if (rental.llmProjectId) return llmKey(rental.llmProjectId);
  if (rental.githubRepo) {
    return repoKey(rental.githubRepo.githubAccountId, rental.githubRepo.fullName);
  }
  return rental.localProject ? localKey(rental.localProject.path) : null;
}

// A rental that has completed creation successfully.
export function isLive(rental: Rental): boolean {
  return rental.status === RentalStatus.READY || rental.status === RentalStatus.RUNNING;
}

// The rental currently attached to a repo: a released one is gone, and when a
// repo has several (a failed attempt followed by a retry) the newest wins.
export function rentalForKey(rentals: Record<string, Rental>, key: string | null): Rental | null {
  if (!key) return null;
  let found: Rental | null = null;
  for (const rental of Object.values(rentals)) {
    if (rental.status === RentalStatus.RELEASED || rentalRepoKey(rental) !== key) continue;
    if (!found || rental.createdAt > found.createdAt) found = rental;
  }
  return found;
}

// The per-repo setup form values, parked while another repo is selected.
export interface SetupDraft {
  projectKind: ProjectKind | null;
  selectedIdes: Ide[];
  selectedTools: ToolRequirement[];
  selectedHfAccountId: string | null;
  selectedAccountId: string | null;
  selectedMachineProfileId: string | null;
  vmUsername: string;
  vmPassword: string;
  gpuSettings: GpuSettings;
  // LLM API projects only.
  llmModel: string;
  llmModelBytes: number | null;
  llmModelGated: boolean;
  llmModelTask: string | null;
  apiType: ApiType;
  llmFlavor: string;
  llmTimeLimitMinutes: number;
}

export const EMPTY_DRAFT: SetupDraft = {
  projectKind: null,
  selectedIdes: recommendedIdes("general"),
  selectedTools: [],
  selectedHfAccountId: null,
  selectedAccountId: null,
  selectedMachineProfileId: null,
  vmUsername: "",
  vmPassword: "",
  gpuSettings: INITIAL_GPU_SETTINGS,
  llmModel: "",
  llmModelBytes: null,
  llmModelGated: false,
  llmModelTask: null,
  apiType: "openai",
  llmFlavor: "l40sx1",
  llmTimeLimitMinutes: 60,
};

export interface AppState extends SetupDraft {
  sidebarTab: SidebarTab;
  githubAccountId: string | null;
  // Which repo/rental the detail pane shows. A repo with no rental shows the
  // setup form, which needs `selectedGithubRepo` to be that same repo.
  selectedRepoKey: string | null;
  selectedGithubRepo: SelectedGithubRepo | null;
  // Mutually exclusive with selectedGithubRepo: a folder on this machine.
  selectedLocalProject: LocalProjectSelection | null;
  selectedLlmProject: LlmSelection | null;
  drafts: Record<string, SetupDraft>;
  // The inherited SetupDraft fields are the form for the selected project.
  // `projectKind` is null while detection is still running, and
  // `selectedMachineProfileId` until a machine is picked. A set
  // `selectedHfAccountId` means a Hugging Face account is used instead of AWS.
  rentals: Record<string, Rental>;
  error: string | null;
}

export interface LlmSelection {
  id: string;
  name: string;
}

export type AppAction =
  | { type: "SIDEBAR_TAB_CHANGED"; tab: SidebarTab }
  | { type: "GITHUB_ACCOUNT_SELECTED"; accountId: string | null }
  | { type: "GITHUB_REPO_SELECTED"; selection: SelectedGithubRepo }
  | { type: "LOCAL_PROJECT_SELECTED"; project: LocalProjectSelection }
  | { type: "RENTAL_SELECTED"; rentalId: string }
  | { type: "PROJECT_DETECTED"; kind: ProjectKind | null; tools: ToolRequirement[] }
  | { type: "IDES_CHANGED"; ides: Ide[] }
  | { type: "TOOLS_CHANGED"; tools: ToolRequirement[] }
  | { type: "ACCOUNT_SELECTED"; accountId: string }
  | { type: "HF_ACCOUNT_SELECTED"; accountId: string | null }
  | { type: "MACHINE_PROFILE_SELECTED"; machineProfileId: string | null }
  | { type: "VM_CREDENTIALS_CHANGED"; vmUsername: string; vmPassword: string }
  | { type: "GPU_SETTINGS_CHANGED"; settings: GpuSettings }
  | { type: "LLM_PROJECT_SELECTED"; project: LlmSelection }
  | {
      type: "LLM_SETTINGS_CHANGED";
      settings: Partial<
        Pick<
          SetupDraft,
          | "llmModel"
          | "llmModelBytes"
          | "llmModelGated"
          | "llmModelTask"
          | "apiType"
          | "llmFlavor"
          | "llmTimeLimitMinutes"
        >
      >;
    }
  | { type: "RENTALS_LOADED"; rentals: Rental[] }
  | { type: "RENTAL_CREATED"; rental: Rental }
  | { type: "RENTAL_UPDATED"; rental: Rental }
  | { type: "RENTAL_REMOVED"; rentalId: string }
  | { type: "RENTAL_ERROR"; error: string };

export function createInitialState(): AppState {
  return {
    ...EMPTY_DRAFT,
    sidebarTab: "repos",
    githubAccountId: null,
    selectedRepoKey: null,
    selectedGithubRepo: null,
    selectedLocalProject: null,
    selectedLlmProject: null,
    drafts: {},
    rentals: {},
    error: null,
  };
}

// The key of whatever the setup form currently edits, if anything.
export function setupKey(state: AppState): string | null {
  if (state.selectedGithubRepo) {
    return repoKey(state.selectedGithubRepo.accountId, state.selectedGithubRepo.repo.fullName);
  }
  if (state.selectedLocalProject) return localKey(state.selectedLocalProject.path);
  return state.selectedLlmProject ? llmKey(state.selectedLlmProject.id) : null;
}

// Every project's setup, including what is on screen for the selected one.
export function currentDrafts(state: AppState): Record<string, SetupDraft> {
  const key = setupKey(state);
  if (!key) return state.drafts;
  const draft = Object.fromEntries(
    Object.keys(EMPTY_DRAFT).map((field) => [field, state[field as keyof SetupDraft]]),
  ) as unknown as SetupDraft;
  return { ...state.drafts, [key]: draft };
}

// Park the outgoing project's form and restore the incoming one's.
function switchSetupTarget(state: AppState, incomingKey: string) {
  const drafts = currentDrafts(state);
  return { drafts, draft: drafts[incomingKey] ?? EMPTY_DRAFT };
}

export function rentalReducer(state: AppState, action: AppAction): AppState {
  switch (action.type) {
    case "SIDEBAR_TAB_CHANGED":
      return { ...state, sidebarTab: action.tab };
    case "GITHUB_ACCOUNT_SELECTED":
      return { ...state, githubAccountId: action.accountId };
    case "GITHUB_REPO_SELECTED": {
      const { accountId, repo } = action.selection;
      const key = repoKey(accountId, repo.fullName);
      const { drafts, draft } = switchSetupTarget(state, key);
      return {
        ...state,
        drafts,
        selectedRepoKey: key,
        selectedGithubRepo: action.selection,
        selectedLocalProject: null,
        selectedLlmProject: null,
        ...draft,
        error: null,
      };
    }
    case "LOCAL_PROJECT_SELECTED": {
      const key = localKey(action.project.path);
      const { drafts, draft } = switchSetupTarget(state, key);
      return {
        ...state,
        drafts,
        selectedRepoKey: key,
        selectedGithubRepo: null,
        selectedLocalProject: action.project,
        selectedLlmProject: null,
        ...draft,
        error: null,
      };
    }
    case "LLM_PROJECT_SELECTED": {
      const key = llmKey(action.project.id);
      const { drafts, draft } = switchSetupTarget(state, key);
      return {
        ...state,
        drafts,
        selectedRepoKey: key,
        selectedGithubRepo: null,
        selectedLocalProject: null,
        selectedLlmProject: action.project,
        ...draft,
        error: null,
      };
    }
    case "RENTAL_SELECTED": {
      const rental = state.rentals[action.rentalId];
      const key = rental ? rentalRepoKey(rental) : null;
      return key ? { ...state, selectedRepoKey: key, error: null } : state;
    }
    case "PROJECT_DETECTED":
      // Re-apply the recommendations each time a new project is detected;
      // the user can still change them afterwards via IDES_CHANGED /
      // TOOLS_CHANGED.
      return {
        ...state,
        projectKind: action.kind,
        selectedIdes: action.kind ? recommendedIdes(action.kind) : state.selectedIdes,
        selectedTools: action.kind ? action.tools : state.selectedTools,
      };
    case "IDES_CHANGED":
      return { ...state, selectedIdes: action.ides };
    case "TOOLS_CHANGED":
      return { ...state, selectedTools: action.tools };
    case "ACCOUNT_SELECTED":
      // Instance types are listed per account (region), so a new account
      // means picking again from its list.
      return {
        ...state,
        selectedAccountId: action.accountId,
        selectedHfAccountId: null,
        selectedMachineProfileId:
          action.accountId === state.selectedAccountId ? state.selectedMachineProfileId : null,
        error: null,
      };
    case "HF_ACCOUNT_SELECTED":
      // The AWS selection is kept for when the user switches back.
      return { ...state, selectedHfAccountId: action.accountId, error: null };
    case "MACHINE_PROFILE_SELECTED":
      return { ...state, selectedMachineProfileId: action.machineProfileId, error: null };
    case "VM_CREDENTIALS_CHANGED":
      return { ...state, vmUsername: action.vmUsername, vmPassword: action.vmPassword, error: null };
    case "GPU_SETTINGS_CHANGED":
      return { ...state, gpuSettings: action.settings };
    case "LLM_SETTINGS_CHANGED":
      return { ...state, ...action.settings, error: null };
    case "RENTALS_LOADED": {
      // Merge: a rental already tracked this session is at least as fresh.
      const rentals = { ...state.rentals };
      for (const rental of action.rentals) rentals[rental.id] ??= rental;
      // Launching into restored VMs: open on the Rentals tab.
      const restoredLive =
        Object.keys(state.rentals).length === 0 && action.rentals.some(isLive);
      return { ...state, rentals, sidebarTab: restoredLive ? "rentals" : state.sidebarTab };
    }
    case "RENTAL_CREATED":
      return {
        ...state,
        rentals: { ...state.rentals, [action.rental.id]: action.rental },
        error: null,
      };
    case "RENTAL_UPDATED": {
      const previous = state.rentals[action.rental.id];
      const next = { ...state, rentals: { ...state.rentals, [action.rental.id]: action.rental } };
      // A repo "moves" to Rentals when its rental first completes
      // successfully — but only pull the user along if they're still on it.
      const key = rentalRepoKey(action.rental);
      if (previous && !isLive(previous) && isLive(action.rental) && key === state.selectedRepoKey) {
        next.sidebarTab = "rentals";
      }
      return next;
    }
    case "RENTAL_REMOVED": {
      const { [action.rentalId]: _removed, ...rentals } = state.rentals;
      return { ...state, rentals };
    }
    case "RENTAL_ERROR":
      return { ...state, error: action.error };
    default:
      return state;
  }
}
