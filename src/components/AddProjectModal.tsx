import { useEffect, useMemo, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { FolderOpen, Search } from "lucide-react";
import { GITHUB_ACCOUNTS_CHANGED, emit } from "../lib/events";
import { listGithubAccounts, listGithubRepos } from "../lib/github";
import { matchesQuery } from "../lib/repoFilter";
import { projectKey } from "../lib/savedProjects";
import { useSavedProjects } from "../state/useSavedProjects";
import type { GithubAccount, GithubRepo } from "../types/github";
import type { SavedProject } from "../types/savedProject";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { cx } from "../ui/cx";
import { Field, Input, inputClass, Select } from "../ui/Field";
import { Modal } from "../ui/Modal";
import { SegmentedTabs, type TabItem } from "../ui/Tabs";
import { LinkGithubButton } from "./LinkGithubButton";

type Tab = "import" | "local";
type Provider = "github" | "gitlab" | "bitbucket";

const TABS: TabItem<Tab>[] = [
  { id: "import", label: "Import from Git" },
  { id: "local", label: "Local folder" },
];

function folderName(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

export function AddProjectModal({
  onClose,
  onAdded,
  onOpenSettings,
}: {
  onClose: () => void;
  onAdded: (project: SavedProject) => void;
  onOpenSettings: () => void;
}) {
  const [tab, setTab] = useState<Tab>("import");
  const { projects, add } = useSavedProjects();

  function addAndClose(project: SavedProject) {
    add(project);
    onAdded(project);
    onClose();
  }

  return (
    <Modal
      size="xl"
      title="Add project"
      subtitle="Import a repository or add a folder from this machine."
      onClose={onClose}
    >
      <SegmentedTabs label="Project source" items={TABS} value={tab} onChange={setTab} />
      {tab === "import" ? (
        <ImportTab
          saved={new Set(projects.map(projectKey))}
          onAdd={addAndClose}
          onOpenSettings={() => {
            onClose();
            onOpenSettings();
          }}
        />
      ) : (
        <LocalTab saved={new Set(projects.map(projectKey))} onAdd={addAndClose} />
      )}
    </Modal>
  );
}

function ImportTab({
  saved,
  onAdd,
  onOpenSettings,
}: {
  saved: Set<string>;
  onAdd: (project: SavedProject) => void;
  onOpenSettings: () => void;
}) {
  const [provider, setProvider] = useState<Provider>("github");
  const [accounts, setAccounts] = useState<GithubAccount[] | null>(null);
  const [accountId, setAccountId] = useState<string | null>(null);
  const [repos, setRepos] = useState<GithubRepo[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");

  async function refreshAccounts(selectId?: string) {
    const list = await listGithubAccounts().catch(() => []);
    setAccounts(list);
    setAccountId((current) => selectId ?? (list.some((a) => a.id === current) ? current : list[0]?.id ?? null));
  }

  useEffect(() => {
    void refreshAccounts();
  }, []);

  useEffect(() => {
    if (!accountId) {
      setRepos([]);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    listGithubRepos(accountId)
      .then((list) => {
        if (!cancelled) setRepos(list);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [accountId]);

  const visible = useMemo(
    () => repos.filter((r) => matchesQuery(query, r.fullName)),
    [repos, query],
  );

  return (
    <div className="flex flex-col gap-gutter-md">
      <Field label="Provider">
        <Select
          className="font-sans text-body-sm"
          value={provider}
          onChange={(e) => setProvider(e.target.value as Provider)}
        >
          <option value="github">GitHub</option>
          <option value="gitlab">GitLab</option>
          <option value="bitbucket">Bitbucket</option>
        </Select>
      </Field>

      {provider !== "github" ? (
        <div className="flex flex-col items-start gap-gutter-sm rounded border border-light-outline-variant bg-light-surface-container-low p-gutter-lg">
          <Badge>Coming soon</Badge>
          <p className="text-body-sm text-light-on-surface-variant">
            {provider === "gitlab" ? "GitLab" : "Bitbucket"} integration is not available yet. You can
            import from GitHub or add a local folder now.
          </p>
          <Button size="sm" onClick={onOpenSettings}>
            Open Settings
          </Button>
        </div>
      ) : accounts === null ? (
        <p className="text-body-sm text-light-on-surface-variant">Loading accounts…</p>
      ) : accounts.length === 0 ? (
        <div className="flex flex-col items-start gap-gutter-sm rounded border border-light-outline-variant bg-light-surface-container-low p-gutter-lg">
          <p className="text-body-sm text-light-on-surface-variant">
            Link a GitHub account to browse and import your repositories.
          </p>
          <div className="w-44">
            <LinkGithubButton
              onLinked={async (account) => {
                await refreshAccounts(account.id);
                emit(GITHUB_ACCOUNTS_CHANGED);
              }}
            />
          </div>
        </div>
      ) : (
        <>
          <div className="flex items-center gap-gutter-sm">
            <Select
              aria-label="GitHub account"
              className="w-56 shrink-0 font-sans text-body-sm"
              value={accountId ?? ""}
              onChange={(e) => setAccountId(e.target.value)}
            >
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  @{a.login}
                </option>
              ))}
            </Select>
            <label className="relative flex min-w-0 flex-1 items-center">
              <Search
                size={16}
                aria-hidden
                className="pointer-events-none absolute left-gutter-sm text-light-on-surface-variant"
              />
              <input
                type="search"
                autoFocus
                placeholder="Search repositories..."
                className={cx(inputClass, "w-full pl-gutter-xl font-sans text-body-sm")}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </label>
          </div>

          <div className="max-h-80 divide-y divide-light-outline-variant overflow-y-auto rounded border border-light-outline-variant">
            {loading && (
              <p className="p-gutter-md text-body-sm text-light-on-surface-variant">Loading repositories…</p>
            )}
            {error && <p className="p-gutter-md text-body-sm text-error">{error}</p>}
            {!loading && !error && visible.length === 0 && (
              <p className="p-gutter-md text-body-sm text-light-on-surface-variant">
                {query ? "No repositories match." : "No repositories found."}
              </p>
            )}
            {visible.map((repo) => {
              const project: SavedProject = {
                source: "github",
                accountId: accountId!,
                repo,
                addedAt: new Date().toISOString(),
              };
              const added = saved.has(projectKey(project));
              return (
                <div
                  key={repo.id}
                  className="flex items-center justify-between gap-gutter-md bg-light-surface-container-lowest px-gutter-md py-gutter-sm"
                >
                  <div className="min-w-0">
                    <p className="truncate font-mono text-mono-md">{repo.fullName}</p>
                    <p className="text-label-sm text-light-on-surface-variant">
                      {repo.private ? "Private" : "Public"} · {repo.defaultBranch}
                    </p>
                  </div>
                  <Button
                    variant={added ? "outline" : "primary"}
                    size="sm"
                    disabled={added}
                    onClick={() => onAdd(project)}
                  >
                    {added ? "Added" : "Add project"}
                  </Button>
                </div>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}

function LocalTab({
  saved,
  onAdd,
}: {
  saved: Set<string>;
  onAdd: (project: SavedProject) => void;
}) {
  const [path, setPath] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);

  async function choose() {
    setError(null);
    try {
      const picked = await open({ directory: true, multiple: false, title: "Choose a project folder" });
      if (typeof picked === "string") {
        setPath(picked);
        setName(folderName(picked));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  const project: SavedProject | null = path
    ? { source: "local", path, name: name.trim() || folderName(path), addedAt: new Date().toISOString() }
    : null;
  const alreadyAdded = project ? saved.has(projectKey(project)) : false;

  return (
    <div className="flex flex-col gap-gutter-md">
      <p className="text-body-sm text-light-on-surface-variant">
        The folder is copied to the VM when you start renting. When you stop, you can copy your changes
        back.
      </p>
      <div className="flex items-center gap-gutter-sm rounded border border-light-outline-variant bg-light-surface-container-low p-gutter-md">
        <Button onClick={choose}>
          <FolderOpen size={16} aria-hidden />
          Choose folder
        </Button>
        <span className="min-w-0 flex-1 truncate font-mono text-mono-sm text-light-on-surface-variant">
          {path ?? "No folder chosen"}
        </span>
      </div>
      {path && (
        <Field label="Project name">
          <Input value={name} onChange={(e) => setName(e.target.value)} className="font-sans text-body-sm" />
        </Field>
      )}
      {error && <p className="text-body-sm text-error">{error}</p>}
      <div className="flex items-center justify-end gap-gutter-sm">
        {alreadyAdded && <span className="text-body-sm text-light-on-surface-variant">Already in your projects.</span>}
        <Button variant="primary" disabled={!project || alreadyAdded} onClick={() => project && onAdd(project)}>
          Add project
        </Button>
      </div>
    </div>
  );
}
