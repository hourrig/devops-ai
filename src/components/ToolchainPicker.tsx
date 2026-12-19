import { Plus, X } from "lucide-react";
import { useRentalState } from "../state/RentalContext";
import {
  TOOL_LABELS,
  TOOL_SOURCE_LABELS,
  isValidToolVersion,
  type ToolRequirement,
} from "../types/project";
import { Card } from "../ui/Card";
import { cx } from "../ui/cx";

// Lists the tools detected from the project's README (first) and version
// files, for mise to preinstall on the VM. Every row is editable before the
// rental starts.
export function ToolchainPicker() {
  const { state, dispatch } = useRentalState();
  const { selectedGithubRepo, selectedLocalProject, projectKind, selectedTools } = state;

  const hasProject = selectedGithubRepo !== null || selectedLocalProject !== null;
  const addable = Object.keys(TOOL_LABELS).filter(
    (tool) => !selectedTools.some((t) => t.tool === tool),
  );

  function setTools(tools: ToolRequirement[]) {
    dispatch({ type: "TOOLS_CHANGED", tools });
  }

  function setVersion(tool: string, version: string) {
    setTools(selectedTools.map((t) => (t.tool === tool ? { ...t, version, source: "user" } : t)));
  }

  function remove(tool: string) {
    setTools(selectedTools.filter((t) => t.tool !== tool));
  }

  function add(tool: string) {
    if (tool) setTools([...selectedTools, { tool, version: "latest", source: "user" }]);
  }

  if (!hasProject) return null;

  return (
    <Card title="Preinstalled software">
      <p className="text-body-sm text-light-on-surface-variant">
        {projectKind
          ? "Detected from the README and version files. Installed with mise after the repo is cloned."
          : "Reading README…"}
      </p>
      {projectKind && selectedTools.length === 0 && (
        <p className="text-body-sm text-light-on-surface-variant">No tools detected.</p>
      )}
      <div className="flex flex-wrap items-center gap-gutter-sm pt-gutter-xs">
        {selectedTools.map((t) => (
          <div
            key={t.tool}
            className="inline-flex items-center gap-gutter-sm rounded border border-light-outline-variant bg-light-surface-container-low px-gutter-sm py-gutter-xs"
          >
            <span className="text-label-lg">{TOOL_LABELS[t.tool] ?? t.tool}</span>
            <input
              type="text"
              aria-label={`${TOOL_LABELS[t.tool] ?? t.tool} version`}
              value={t.version}
              onChange={(e) => setVersion(t.tool, e.target.value.trim())}
              className={cx(
                "w-20 rounded-sm border bg-light-surface-container-lowest px-gutter-xs py-0.5 font-mono text-mono-sm tabular-nums focus:outline-none",
                isValidToolVersion(t.version)
                  ? "border-light-outline-variant focus:border-light-on-surface"
                  : "border-error",
              )}
            />
            <span className="text-label-sm text-light-on-surface-variant">
              {TOOL_SOURCE_LABELS[t.source]}
            </span>
            <button
              type="button"
              aria-label={`Remove ${t.tool}`}
              onClick={() => remove(t.tool)}
              className="cursor-pointer text-light-on-surface-variant hover:text-light-on-surface"
            >
              <X size={14} aria-hidden />
            </button>
          </div>
        ))}
        {projectKind && addable.length > 0 && (
          <label className="relative inline-flex cursor-pointer items-center gap-gutter-xs rounded border border-light-outline-variant bg-light-surface-container-lowest px-gutter-sm py-gutter-xs text-label-md hover:bg-light-surface-container">
            <Plus size={16} aria-hidden />
            Add tool
            <select
              value=""
              aria-label="Add tool"
              onChange={(e) => add(e.target.value)}
              className="absolute inset-0 cursor-pointer opacity-0"
            >
              <option value="" />
              {addable.map((tool) => (
                <option key={tool} value={tool}>
                  {TOOL_LABELS[tool]}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
    </Card>
  );
}
