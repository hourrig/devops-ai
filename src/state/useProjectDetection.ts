import { useEffect, useRef } from "react";
import { detectGithubProject } from "../lib/github";
import { detectLocalProject } from "../lib/localProject";
import { useRentalState } from "./RentalContext";

// Detects the selected repo's type and toolchain, feeding both the IDE and
// toolchain recommendations. Called once from WorkspaceScreen so the GitHub
// fetch isn't duplicated per picker. A repo whose draft already holds a
// detection result (re-selected from the sidebar) is not fetched again.
export function useProjectDetection() {
  const { state, dispatch } = useRentalState();
  const { selectedGithubRepo, selectedLocalProject, projectKind } = state;
  const detectedRef = useRef(projectKind !== null);
  detectedRef.current = projectKind !== null;

  useEffect(() => {
    if (detectedRef.current) return;
    const detect = selectedGithubRepo
      ? detectGithubProject(
          selectedGithubRepo.accountId,
          selectedGithubRepo.repo.fullName,
          selectedGithubRepo.repo.defaultBranch,
        )
      : selectedLocalProject
        ? detectLocalProject(selectedLocalProject.path)
        : null;
    if (!detect) return;

    let cancelled = false;
    detect
      .catch(() => ({ kind: "general" as const, tools: [] }))
      .then(({ kind, tools }) => {
        if (!cancelled) dispatch({ type: "PROJECT_DETECTED", kind, tools });
      });
    return () => {
      cancelled = true;
    };
  }, [selectedGithubRepo, selectedLocalProject, dispatch]);
}
