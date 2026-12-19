import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Lock, Monitor, Search, UserCog } from "lucide-react";
import {
  deleteGithubAccount,
  listGithubAccounts,
  listGithubRepos,
} from "../lib/github";
import { GITHUB_ACCOUNTS_CHANGED } from "../lib/events";
import { matchesQuery } from "../lib/repoFilter";
import {
  isLive,
  rentalForKey,
  rentalRepoKey,
  repoKey,
  type SidebarTab,
} from "../state/rentalReducer";
import { useRentalState } from "../state/RentalContext";
import { RentalStatus, type Rental } from "../types/rental";
import type { GithubAccount, GithubRepo } from "../types/github";
import { LinkGithubButton } from "./LinkGithubButton";
import { RentalCostEstimate } from "./RentalCost";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { cx } from "../ui/cx";
import { inputClass, Select } from "../ui/Field";
import { SegmentedTabs, type TabItem } from "../ui/Tabs";

function statusBadge(rental: Rental): { label: string; dot: string } {
  if (isLive(rental)) return { label: "Running", dot: "bg-signal-orange" };
  if (rental.status === RentalStatus.FAILED) return { label: "Failed", dot: "bg-error" };
  return { label: "Starting", dot: "bg-warning" };
}

export function Sidebar({ onOpenAccounts }: { onOpenAccounts: () => void }) {
  const { state, dispatch } = useRentalState();
  const { sidebarTab, githubAccountId, selectedRepoKey, rentals } = state;

  const [accounts, setAccounts] = useState<GithubAccount[]>([]);
  const [accountsLoaded, setAccountsLoaded] = useState(false);
  const [repos, setRepos] = useState<GithubRepo[]>([]);
  const [reposLoading, setReposLoading] = useState(false);
  const [reposError, setReposError] = useState<string | null>(null);
  const [query, setQuery] = useState("");

  async function refreshAccounts(): Promise<GithubAccount[]> {
    const list = await listGithubAccounts();
    setAccounts(list);
    return list;
  }

  useEffect(() => {
    refreshAccounts()
      .then((list) => {
        if (!githubAccountId && list.length > 0) {
          dispatch({ type: "GITHUB_ACCOUNT_SELECTED", accountId: list[0].id });
        }
      })
      .catch(() => {})
      .finally(() => setAccountsLoaded(true));
    // Only fetch once on mount; linking/unlinking refreshes explicitly.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const onChanged = () => {
      refreshAccounts()
        .then((list) => {
          if (!list.some((a) => a.id === githubAccountId)) {
            dispatch({ type: "GITHUB_ACCOUNT_SELECTED", accountId: list[0]?.id ?? null });
          }
        })
        .catch(() => {});
    };
    window.addEventListener(GITHUB_ACCOUNTS_CHANGED, onChanged);
    return () => window.removeEventListener(GITHUB_ACCOUNTS_CHANGED, onChanged);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [githubAccountId]);

  useEffect(() => {
    if (!githubAccountId) {
      setRepos([]);
      return;
    }
    let cancelled = false;
    setReposLoading(true);
    setReposError(null);
    listGithubRepos(githubAccountId)
      .then((list) => {
        if (!cancelled) setRepos(list);
      })
      .catch((err) => {
        if (!cancelled) setReposError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setReposLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [githubAccountId]);

  async function handleLinked(account: GithubAccount) {
    await refreshAccounts();
    dispatch({ type: "GITHUB_ACCOUNT_SELECTED", accountId: account.id });
  }

  async function handleUnlink() {
    if (!githubAccountId) return;
    await deleteGithubAccount(githubAccountId);
    const list = await refreshAccounts();
    dispatch({ type: "GITHUB_ACCOUNT_SELECTED", accountId: list[0]?.id ?? null });
  }

  const visibleRepos = useMemo(
    () => repos.filter((r) => matchesQuery(query, r.fullName)),
    [repos, query],
  );

  // A repo "moves" to Rentals once its rental is live; it stays in Repositories too.
  const visibleRentals = useMemo(
    () =>
      Object.values(rentals)
        .filter(
          (r) =>
            isLive(r) &&
            r.githubRepo &&
            (!githubAccountId || r.githubRepo.githubAccountId === githubAccountId) &&
            matchesQuery(query, r.githubRepo.fullName, r.projectName),
        )
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
    [rentals, githubAccountId, query],
  );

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

        {accounts.length > 0 && (
          <div className="flex items-center gap-gutter-xs">
            <Select
              aria-label="GitHub account"
              className="min-w-0 flex-1 font-sans text-body-sm"
              value={githubAccountId ?? ""}
              onChange={(e) => dispatch({ type: "GITHUB_ACCOUNT_SELECTED", accountId: e.target.value })}
            >
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  GitHub · @{a.login}
                </option>
              ))}
            </Select>
            <Button variant="outline" size="sm" pill={false} onClick={handleUnlink}>
              Unlink
            </Button>
          </div>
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
              {visibleRepos.map((repo) => {
                const key = repoKey(githubAccountId!, repo.fullName);
                const rental = rentalForKey(rentals, key);
                const badge = rental ? statusBadge(rental) : null;
                return (
                  <li key={repo.id}>
                    <SidebarRow
                      selected={key === selectedRepoKey}
                      onClick={() =>
                        dispatch({
                          type: "GITHUB_REPO_SELECTED",
                          selection: { accountId: githubAccountId!, repo },
                        })
                      }
                      lead={
                        badge ? (
                          <span className={cx("h-2 w-2 shrink-0 rounded-full", badge.dot)} title={badge.label} />
                        ) : repo.private ? (
                          <Lock size={14} aria-label="Private" className="shrink-0 text-light-on-surface-variant" />
                        ) : null
                      }
                      name={repo.fullName}
                      trail="GitHub"
                    />
                  </li>
                );
              })}
              {accountsLoaded && !githubAccountId && (
                <li className="p-gutter-sm text-body-sm text-light-on-surface-variant">
                  Link a GitHub account to see your projects.
                </li>
              )}
              {reposLoading && (
                <li className="p-gutter-sm text-body-sm text-light-on-surface-variant">Loading projects…</li>
              )}
              {reposError && <li className="p-gutter-sm text-body-sm text-error">{reposError}</li>}
              {githubAccountId && !reposLoading && !reposError && visibleRepos.length === 0 && (
                <li className="p-gutter-sm text-body-sm text-light-on-surface-variant">
                  {query ? "No projects match." : "No projects found."}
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
                        <span className="truncate font-mono text-mono-sm">{rental.githubRepo!.fullName}</span>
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
        <LinkGithubButton onLinked={handleLinked} />
      </div>
    </aside>
  );
}

function SidebarRow({
  selected,
  onClick,
  lead,
  name,
  trail,
}: {
  selected: boolean;
  onClick: () => void;
  lead: ReactNode;
  name: string;
  trail: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cx(
        "flex w-full cursor-pointer items-center justify-between gap-gutter-xs rounded border px-gutter-sm py-gutter-xs text-left",
        selected
          ? "border-light-on-surface bg-light-surface-container-lowest"
          : "border-transparent hover:bg-light-surface-container",
      )}
    >
      <span className="flex min-w-0 items-center gap-gutter-xs">
        {lead}
        <span className="truncate font-mono text-mono-sm">{name}</span>
      </span>
      <span className="shrink-0 text-label-sm text-light-on-surface-variant">{trail}</span>
    </button>
  );
}
