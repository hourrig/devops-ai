import { useEffect, useMemo, useState, type ReactNode } from "react";
import { FolderPlus, Lock, Monitor, Search, Trash2, UserCog } from "lucide-react";
import { GITHUB_ACCOUNTS_CHANGED } from "../lib/events";
import { listGithubAccounts } from "../lib/github";
import { matchesQuery } from "../lib/repoFilter";
import { projectKey, projectName } from "../lib/savedProjects";
import {
  isLive,
  rentalForKey,
  rentalRepoKey,
  type SidebarTab,
} from "../state/rentalReducer";
import { useRentalState } from "../state/RentalContext";
import { useSavedProjects } from "../state/useSavedProjects";
import { RentalStatus, type Rental } from "../types/rental";
import type { GithubAccount } from "../types/github";
import { SOURCE_LABELS, type SavedProject } from "../types/savedProject";
import { RentalCostEstimate } from "./RentalCost";
import { ConfirmDialog } from "./ConfirmDialog";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { cx } from "../ui/cx";
import { inputClass, Select } from "../ui/Field";
import { SegmentedTabs, type TabItem } from "../ui/Tabs";

function statusDot(rental: Rental): { label: string; dot: string } {
  if (isLive(rental)) return { label: "Running", dot: "bg-signal-orange" };
  if (rental.status === RentalStatus.FAILED) return { label: "Failed", dot: "bg-error" };
  return { label: "Starting", dot: "bg-warning" };
}

// "all", "local", or "github:<account id>".
type SourceFilter = string;

function matchesSource(project: SavedProject, filter: SourceFilter): boolean {
  if (filter === "all") return true;
  if (filter === "local") return project.source === "local";
  return project.source === "github" && filter === `github:${project.accountId}`;
}

export function Sidebar({
  onOpenAccounts,
  onAddProject,
}: {
  onOpenAccounts: () => void;
  onAddProject: () => void;
}) {
  const { state, dispatch } = useRentalState();
  const { sidebarTab, selectedRepoKey, rentals } = state;
  const { projects, remove } = useSavedProjects();

  const [accounts, setAccounts] = useState<GithubAccount[]>([]);
  const [filter, setFilter] = useState<SourceFilter>("all");
  const [query, setQuery] = useState("");
  const [pendingRemove, setPendingRemove] = useState<SavedProject | null>(null);

  useEffect(() => {
    const load = () =>
      listGithubAccounts()
        .then(setAccounts)
        .catch(() => {});
    void load();
    window.addEventListener(GITHUB_ACCOUNTS_CHANGED, load);
    return () => window.removeEventListener(GITHUB_ACCOUNTS_CHANGED, load);
  }, []);

  // A filter pointing at an unlinked account would hide everything.
  const effectiveFilter =
    filter.startsWith("github:") && !accounts.some((a) => `github:${a.id}` === filter)
      ? "all"
      : filter;

  const visibleProjects = useMemo(
    () =>
      projects.filter(
        (p) => matchesSource(p, effectiveFilter) && matchesQuery(query, projectName(p)),
      ),
    [projects, effectiveFilter, query],
  );

  const visibleRentals = useMemo(
    () =>
      Object.values(rentals)
        .filter(
          (r) =>
            isLive(r) &&
            (r.githubRepo || r.localProject) &&
            matchesQuery(query, r.githubRepo?.fullName ?? "", r.localProject?.name ?? "", r.projectName),
        )
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
    [rentals, query],
  );

  function selectProject(project: SavedProject) {
    if (project.source === "github") {
      dispatch({
        type: "GITHUB_REPO_SELECTED",
        selection: { accountId: project.accountId, repo: project.repo },
      });
    } else {
      dispatch({
        type: "LOCAL_PROJECT_SELECTED",
        project: { path: project.path, name: project.name },
      });
    }
  }

  const rentalCount = Object.values(rentals).filter(isLive).length;
  const tabs: TabItem<SidebarTab>[] = [
    { id: "repos", label: "Projects" },
    {
      id: "rentals",
      label: "Rentals",
      badge:
        rentalCount > 0 ? (
          <Badge tone="signal" className="min-w-5 justify-center px-gutter-xs font-mono tabular-nums">
            {rentalCount}
          </Badge>
        ) : undefined,
    },
  ];

  return (
    <aside className="flex w-72 shrink-0 flex-col justify-between border-r border-light-outline-variant bg-light-surface-container-low">
      <div className="flex min-h-0 flex-1 flex-col gap-gutter-md p-gutter-md">
        <SegmentedTabs
          label="Sidebar view"
          items={tabs}
          value={sidebarTab}
          onChange={(tab) => dispatch({ type: "SIDEBAR_TAB_CHANGED", tab })}
        />

        {sidebarTab === "repos" && (
          <Select
            aria-label="Filter project source"
            className="w-full font-sans text-body-sm"
            value={effectiveFilter}
            onChange={(e) => setFilter(e.target.value)}
          >
            <option value="all">All sources</option>
            {accounts.map((a) => (
              <option key={a.id} value={`github:${a.id}`}>
                GitHub · @{a.login}
              </option>
            ))}
            <option value="local">Local folders</option>
          </Select>
        )}

        <label className="relative flex items-center">
          <Search
            size={16}
            aria-hidden
            className="pointer-events-none absolute left-gutter-sm text-light-on-surface-variant"
          />
          <input
            type="search"
            className={cx(inputClass, "w-full pl-gutter-xl font-sans text-body-sm")}
            placeholder={sidebarTab === "repos" ? "Search projects..." : "Search rentals..."}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>

        <ul className="m-0 flex min-h-0 flex-1 list-none flex-col gap-gutter-xs overflow-y-auto p-0">
          {sidebarTab === "repos" ? (
            <>
              {visibleProjects.map((project) => {
                const key = projectKey(project);
                const rental = rentalForKey(rentals, key);
                const dot = rental ? statusDot(rental) : null;
                return (
                  <li key={key}>
                    <ProjectRow
                      selected={key === selectedRepoKey}
                      onSelect={() => selectProject(project)}
                      onRemove={() => setPendingRemove(project)}
                      lead={
                        dot ? (
                          <span className={cx("h-2 w-2 shrink-0 rounded-full", dot.dot)} title={dot.label} />
                        ) : project.source === "github" && project.repo.private ? (
                          <Lock size={14} aria-label="Private" className="shrink-0 text-light-on-surface-variant" />
                        ) : null
                      }
                      name={projectName(project)}
                      trail={SOURCE_LABELS[project.source]}
                    />
                  </li>
                );
              })}
              {visibleProjects.length === 0 && (
                <li className="p-gutter-sm text-body-sm text-light-on-surface-variant">
                  {projects.length === 0
                    ? "No projects yet. Add one to get started."
                    : "No projects match."}
                </li>
              )}
            </>
          ) : (
            <>
              {visibleRentals.map((rental) => {
                const key = rentalRepoKey(rental);
                return (
                  <li key={rental.id}>
                    <button
                      type="button"
                      onClick={() => dispatch({ type: "RENTAL_SELECTED", rentalId: rental.id })}
                      className={cx(
                        "flex w-full cursor-pointer flex-col gap-gutter-xs rounded border bg-light-surface-container-lowest p-gutter-sm text-left",
                        key === selectedRepoKey
                          ? "border-light-on-surface"
                          : "border-light-outline-variant hover:border-light-outline",
                      )}
                    >
                      <span className="flex items-center justify-between gap-gutter-xs">
                        <span className="truncate font-mono text-mono-sm">
                          {rental.githubRepo?.fullName ?? rental.localProject?.name ?? rental.projectName}
                        </span>
                        <span className="h-2 w-2 shrink-0 rounded-full bg-signal-orange" />
                      </span>
                      <span className="font-mono text-label-sm tabular-nums text-light-on-surface-variant">
                        AWS · {rental.machineProfile}
                      </span>
                      <span className="inline-flex items-center gap-gutter-xs text-label-sm text-success">
                        <Monitor size={14} aria-hidden />
                        Running <RentalCostEstimate rental={rental} compact />
                      </span>
                    </button>
                  </li>
                );
              })}
              {visibleRentals.length === 0 && (
                <li className="p-gutter-sm text-body-sm text-light-on-surface-variant">
                  {query ? "No rentals match." : "No rentals yet. Start one from a project."}
                </li>
              )}
            </>
          )}
        </ul>
      </div>

      <div className="flex flex-col gap-gutter-xs border-t border-light-outline-variant bg-light-surface-container-low p-gutter-md">
        <Button variant="outline" pill={false} size="sm" className="w-full" onClick={onOpenAccounts}>
          <UserCog size={16} aria-hidden />
          Manage Accounts
        </Button>
        <Button variant="dark" pill={false} size="sm" className="w-full" onClick={onAddProject}>
          <FolderPlus size={16} aria-hidden />
          Add project
        </Button>
      </div>

      {pendingRemove && (
        <ConfirmDialog
          title="Remove project?"
          message={`Remove ${projectName(pendingRemove)} from your projects? Any running VM stays under Rentals.`}
          confirmLabel="Remove"
          onConfirm={() => {
            remove(projectKey(pendingRemove));
            setPendingRemove(null);
          }}
          onCancel={() => setPendingRemove(null)}
        />
      )}
    </aside>
  );
}

function ProjectRow({
  selected,
  onSelect,
  onRemove,
  lead,
  name,
  trail,
}: {
  selected: boolean;
  onSelect: () => void;
  onRemove: () => void;
  lead: ReactNode;
  name: string;
  trail: string;
}) {
  return (
    <div
      className={cx(
        "group relative flex items-center rounded border",
        selected
          ? "border-light-on-surface bg-light-surface-container-lowest"
          : "border-transparent hover:bg-light-surface-container",
      )}
    >
      <button
        type="button"
        onClick={onSelect}
        className="flex min-w-0 flex-1 cursor-pointer items-center justify-between gap-gutter-xs px-gutter-sm py-gutter-xs text-left"
      >
        <span className="flex min-w-0 items-center gap-gutter-xs">
          {lead}
          <span className="truncate font-mono text-mono-sm">{name}</span>
        </span>
        <span className="shrink-0 text-label-sm text-light-on-surface-variant group-focus-within:hidden group-hover:hidden">
          {trail}
        </span>
      </button>
      <button
        type="button"
        aria-label={`Remove ${name}`}
        title="Remove project"
        onClick={onRemove}
        className="mr-gutter-xs hidden h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-sm text-light-on-surface-variant hover:bg-error-container hover:text-error focus:inline-flex group-focus-within:inline-flex group-hover:inline-flex"
      >
        <Trash2 size={14} aria-hidden />
      </button>
    </div>
  );
}
