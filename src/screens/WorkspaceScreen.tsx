import { AddProjectModal } from "../components/AddProjectModal";
import { AppHeader } from "../components/AppHeader";
import { AutoStoppedBanner } from "../components/AutoStoppedBanner";
import { Sidebar } from "../components/Sidebar";
import { useState } from "react";
import { useRentalState } from "../state/RentalContext";
import { rentalForKey, setupKey } from "../state/rentalReducer";
import { useProjectDetection } from "../state/useProjectDetection";
import { useRentalSync } from "../state/useRentalSync";
import { RentalStatus } from "../types/rental";
import { LlmScreen } from "./LlmScreen";
import { RepoSetup } from "./RepoSetup";
import { VmDetail } from "./VmDetail";

// Master/detail landing screen: repos and rentals on the left, the selected
// one on the right. Every live rental keeps its own mounted VmDetail.
export function WorkspaceScreen({ onOpenAccounts }: { onOpenAccounts: () => void }) {
  const { state, dispatch } = useRentalState();
  const [addOpen, setAddOpen] = useState(false);
  useProjectDetection();
  useRentalSync();

  const selectedRental = rentalForKey(state.rentals, state.selectedRepoKey);
  // An LLM project's own screen shows its deployment, so it has no VM view.
  const llmSelected =
    state.selectedLlmProject !== null && setupKey(state) === state.selectedRepoKey;
  const showSetup =
    !llmSelected &&
    !selectedRental &&
    state.selectedRepoKey !== null &&
    // Never show one project's form while another is selected.
    setupKey(state) === state.selectedRepoKey;

  return (
    <div className="flex h-screen flex-col bg-light-surface text-left">
      <AppHeader onOpenSettings={onOpenAccounts} />
      <div className="flex min-h-0 flex-1">
        <Sidebar onAddProject={() => setAddOpen(true)} />
        <main className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden p-gutter-lg">
        <AutoStoppedBanner
          rentals={Object.values(state.rentals)}
          onDismiss={(rentalId) => dispatch({ type: "RENTAL_REMOVED", rentalId })}
        />
        {Object.values(state.rentals)
          .filter((r) => r.status !== RentalStatus.RELEASED && !r.llmProjectId)
          .map((rental) => (
            <VmDetail key={rental.id} rental={rental} visible={rental.id === selectedRental?.id} />
          ))}
        {/* Keyed so each project gets its own cards, built from its saved setup. */}
        {showSetup && <RepoSetup key={state.selectedRepoKey} onOpenAccounts={onOpenAccounts} />}
        {llmSelected && <LlmScreen key={state.selectedRepoKey} onOpenAccounts={onOpenAccounts} />}
        {!selectedRental && !showSetup && !llmSelected && (
          <p className="text-body-md text-light-on-surface-variant">
            Select a project or rental to get started.
          </p>
        )}
        </main>
      </div>
      {addOpen && (
        <AddProjectModal
          onClose={() => setAddOpen(false)}
          onOpenSettings={onOpenAccounts}
          onAdded={(project) => {
            dispatch({ type: "SIDEBAR_TAB_CHANGED", tab: "repos" });
            if (project.source === "github") {
              dispatch({
                type: "GITHUB_REPO_SELECTED",
                selection: { accountId: project.accountId, repo: project.repo },
              });
            } else if (project.source === "llm") {
              dispatch({
                type: "LLM_PROJECT_SELECTED",
                project: { id: project.id, name: project.name },
              });
            } else if (project.source === "local") {
              dispatch({
                type: "LOCAL_PROJECT_SELECTED",
                project: { path: project.path, name: project.name },
              });
            }
          }}
        />
      )}
    </div>
  );
}
