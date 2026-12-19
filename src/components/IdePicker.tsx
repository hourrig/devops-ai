import { useRentalState } from "../state/RentalContext";
import { IDE_LABELS, PROJECT_KIND_LABELS, recommendedIdes, type Ide } from "../types/project";
import { Card } from "../ui/Card";

const ALL_IDES: Ide[] = ["vscode", "androidStudio"];

// Preselects the recommended IDE for the detected project type (see
// useProjectDetection); the user can override the choice before starting.
export function IdePicker() {
  const { state, dispatch } = useRentalState();
  const { selectedGithubRepo, selectedLocalProject, projectKind, selectedIdes } = state;

  function toggle(ide: Ide, checked: boolean) {
    const ides = checked
      ? ALL_IDES.filter((i) => i === ide || selectedIdes.includes(i))
      : selectedIdes.filter((i) => i !== ide);
    dispatch({ type: "IDES_CHANGED", ides });
  }

  const hasProject = selectedGithubRepo !== null || selectedLocalProject !== null;
  const recommended = projectKind ? recommendedIdes(projectKind) : [];

  return (
    <Card
      title="IDE"
      aside={
        hasProject
          ? projectKind
            ? `Detected: ${PROJECT_KIND_LABELS[projectKind]}`
            : "Detecting project type…"
          : undefined
      }
    >
      <div className="flex flex-wrap items-center gap-gutter-md pt-gutter-xs">
        {ALL_IDES.map((ide) => (
          <label key={ide} className="inline-flex cursor-pointer items-center gap-gutter-xs">
            <input
              type="checkbox"
              className="accent-light-primary"
              checked={selectedIdes.includes(ide)}
              onChange={(e) => toggle(ide, e.target.checked)}
            />
            <span className="text-body-md">
              {IDE_LABELS[ide]}
              {recommended.includes(ide) && " (recommended)"}
            </span>
          </label>
        ))}
      </div>
    </Card>
  );
}
