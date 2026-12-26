import { useEffect, useState, type FormEvent } from "react";
import { ShieldCheck } from "lucide-react";
import { addCloudAccount, deleteCloudAccount, listCloudAccounts } from "../lib/accounts";
import { CLOUD_ACCOUNTS_CHANGED, GITHUB_ACCOUNTS_CHANGED, emit } from "../lib/events";
import { deleteGithubAccount, listGithubAccounts } from "../lib/github";
import { addHfAccount, deleteHfAccount, listHfAccounts, type HfAccount } from "../lib/llm";
import type { CloudAccount } from "../types/account";
import type { GithubAccount } from "../types/github";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { LinkGithubButton } from "../components/LinkGithubButton";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { Field, Input, Select } from "../ui/Field";
import { Modal } from "../ui/Modal";
import { useUpdater } from "../state/UpdateContext";
import { PROVIDER_NAMES, ProviderLogo, type Provider } from "../ui/ProviderLogo";

function maskAccessKey(key: string): string {
  if (key.length <= 8) return key;
  return `${key.slice(0, 4)}…${key.slice(-4)}`;
}

type Pending = { kind: "cloud" | "hf" | "github"; id: string } | null;

function Row({
  lead,
  title,
  meta,
  onRemove,
}: {
  lead: React.ReactNode;
  title: string;
  meta: string;
  onRemove: () => void;
}) {
  return (
    <div className="flex items-center justify-between gap-gutter-md bg-light-surface-container-lowest px-gutter-md py-gutter-sm">
      <div className="flex min-w-0 items-center gap-gutter-sm">
        {lead}
        <div className="min-w-0">
          <p className="truncate font-mono text-mono-md">{title}</p>
          <p className="truncate font-mono text-label-sm text-light-on-surface-variant">{meta}</p>
        </div>
      </div>
      <Button variant="danger-outline" size="sm" pill={false} onClick={onRemove}>
        Remove
      </Button>
    </div>
  );
}

function UpdatesSection() {
  const { currentVersion, phase, update, lastResult, error, checkNow, openDialog } = useUpdater();
  const checking = phase === "checking";

  return (
    <section className="flex flex-col gap-gutter-sm">
      <h2 className="text-title-md">Software update</h2>
      <div className="flex flex-wrap items-center justify-between gap-gutter-md rounded border border-light-outline-variant bg-light-surface-container-low p-gutter-md">
        <div>
          <p className="font-mono text-mono-md">Version {currentVersion ?? "…"}</p>
          <p className="text-body-sm text-light-on-surface-variant">
            {lastResult === "up-to-date" && "You're up to date."}
            {lastResult === "available" && update && `Version ${update.version} is available.`}
            {lastResult === "error" && (error ?? "Could not check for updates.")}
            {lastResult === "none" && "The app checks for updates when it starts."}
          </p>
        </div>
        {lastResult === "available" && update ? (
          <Button variant="primary" onClick={openDialog}>
            View update
          </Button>
        ) : (
          <Button disabled={checking} onClick={() => void checkNow()}>
            {checking ? "Checking…" : "Check for updates"}
          </Button>
        )}
      </div>
    </section>
  );
}

export function SettingsModal({ onClose }: { onClose: () => void }) {
  const [clouds, setClouds] = useState<CloudAccount[]>([]);
  const [hfs, setHfs] = useState<HfAccount[]>([]);
  const [gits, setGits] = useState<GithubAccount[]>([]);
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState<Pending>(null);

  const [provider, setProvider] = useState<Provider>("aws");
  const [label, setLabel] = useState("");
  const [region, setRegion] = useState("ap-south-1");
  const [accessKeyId, setAccessKeyId] = useState("");
  const [secretAccessKey, setSecretAccessKey] = useState("");
  const [token, setToken] = useState("");
  const [adding, setAdding] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  async function refresh() {
    const [c, h, g] = await Promise.all([
      listCloudAccounts(),
      listHfAccounts().catch(() => []),
      listGithubAccounts().catch(() => []),
    ]);
    setClouds(c);
    setHfs(h);
    setGits(g);
  }

  useEffect(() => {
    refresh().finally(() => setLoading(false));
  }, []);

  async function handleAdd(e: FormEvent) {
    e.preventDefault();
    setFormError(null);
    setAdding(true);
    try {
      if (provider === "huggingface") {
        await addHfAccount(label, token);
        setToken("");
        setLabel("");
        await refresh();
        emit(CLOUD_ACCOUNTS_CHANGED);
      } else {
        await addCloudAccount({ label, provider: "aws", region, accessKeyId, secretAccessKey });
        setLabel("");
        setAccessKeyId("");
        setSecretAccessKey("");
        await refresh();
        emit(CLOUD_ACCOUNTS_CHANGED);
      }
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err));
    } finally {
      setAdding(false);
    }
  }

  async function handleConfirmRemove() {
    if (!pending) return;
    const { kind, id } = pending;
    setPending(null);
    if (kind === "cloud") {
      await deleteCloudAccount(id);
      emit(CLOUD_ACCOUNTS_CHANGED);
    } else if (kind === "hf") {
      await deleteHfAccount(id);
      emit(CLOUD_ACCOUNTS_CHANGED);
    } else {
      await deleteGithubAccount(id);
      emit(GITHUB_ACCOUNTS_CHANGED);
    }
    await refresh();
  }

  return (
    <>
      <Modal
        size="xl"
        title="Settings & Accounts"
        subtitle="Manage VM provider credentials and Git project sources."
        onClose={onClose}
        footer={
          <>
            <span />
            <Button variant="outline" onClick={onClose}>
              Close
            </Button>
          </>
        }
      >
        <div className="flex items-center gap-gutter-sm rounded border border-success/20 bg-success-container px-gutter-md py-gutter-sm text-on-success-container">
          <ShieldCheck size={18} className="shrink-0" aria-hidden />
          <p className="text-body-sm">
            <strong>Secure credential storage:</strong> credentials are stored in your operating system
            keychain and never transmitted to HourRig servers.
          </p>
        </div>

        <UpdatesSection />

        <section className="flex flex-col gap-gutter-sm">
          <h2 className="text-title-md">Provider Accounts</h2>
          <div className="divide-y divide-light-outline-variant rounded border border-light-outline-variant">
            {loading ? (
              <p className="p-gutter-md text-body-sm text-light-on-surface-variant">Loading…</p>
            ) : clouds.length + hfs.length === 0 ? (
              <p className="p-gutter-md text-body-sm text-light-on-surface-variant">No saved accounts yet.</p>
            ) : (
              <>
                {clouds.map((a) => (
                  <Row
                    key={a.id}
                    lead={<ProviderLogo provider="aws" size="lg" />}
                    title={a.label}
                    meta={`${PROVIDER_NAMES.aws} · ${a.region} · ${maskAccessKey(a.accessKeyId)}`}
                    onRemove={() => setPending({ kind: "cloud", id: a.id })}
                  />
                ))}
                {hfs.map((a) => (
                  <Row
                    key={a.id}
                    lead={<ProviderLogo provider="huggingface" size="lg" />}
                    title={a.label}
                    meta={`${PROVIDER_NAMES.huggingface} · @${a.name}`}
                    onRemove={() => setPending({ kind: "hf", id: a.id })}
                  />
                ))}
              </>
            )}
          </div>

          <form
            onSubmit={handleAdd}
            className="grid grid-cols-1 items-end gap-gutter-sm rounded border border-light-outline-variant bg-light-surface-container-low p-gutter-md md:grid-cols-2"
          >
            <Field label="Provider">
              <Select
                className="font-sans text-body-sm"
                value={provider}
                onChange={(e) => {
                  setProvider(e.target.value as Provider);
                  setFormError(null);
                }}
              >
                <option value="aws">AWS</option>
                <option value="huggingface">Hugging Face</option>
                <option value="azure" disabled>
                  Microsoft Azure (coming soon)
                </option>
                <option value="gcp" disabled>
                  Google Cloud (coming soon)
                </option>
                <option value="e2e" disabled>
                  E2E Networks (coming soon)
                </option>
              </Select>
            </Field>
            <Field label="Account label">
              <Input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="my-cloud-prod" required />
            </Field>
            {provider === "huggingface" ? (
              <>
                <Field label="Access token">
                  <Input
                    type="password"
                    value={token}
                    onChange={(e) => setToken(e.target.value)}
                    placeholder="hf_…"
                    required
                  />
                </Field>
                <p className="self-center text-body-sm text-light-on-surface-variant">
                  The token needs permission to run jobs, and the account needs prepaid credit.
                </p>
              </>
            ) : (
              <>
              <Field label="Region">
                <Input value={region} onChange={(e) => setRegion(e.target.value)} required />
              </Field>
              <Field label="Access Key ID">
                <Input value={accessKeyId} onChange={(e) => setAccessKeyId(e.target.value)} required />
              </Field>
              <Field label="Secret Access Key">
                <Input
                  type="password"
                  value={secretAccessKey}
                  onChange={(e) => setSecretAccessKey(e.target.value)}
                  required
                />
              </Field>
              </>
            )}
            <div className="flex items-center justify-end gap-gutter-sm">
              {formError && <p className="mr-auto text-body-sm text-error">{formError}</p>}
              <Button type="submit" variant="primary" disabled={adding}>
                {adding ? "Validating…" : "Add account"}
              </Button>
            </div>
          </form>
        </section>

        <section className="flex flex-col gap-gutter-sm">
          <div className="flex items-start justify-between gap-gutter-md">
            <div>
              <h2 className="text-title-md">Git & Project Accounts</h2>
              <p className="text-body-sm text-light-on-surface-variant">
                Link GitHub accounts for personal or work repos. GitLab and Bitbucket are coming soon.
              </p>
            </div>
            <div className="w-40 shrink-0">
              <LinkGithubButton
                onLinked={async () => {
                  await refresh();
                  emit(GITHUB_ACCOUNTS_CHANGED);
                }}
              />
            </div>
          </div>
          <div className="divide-y divide-light-outline-variant rounded border border-light-outline-variant">
            {gits.length === 0 ? (
              <p className="p-gutter-md text-body-sm text-light-on-surface-variant">
                No Git accounts linked.
              </p>
            ) : (
              gits.map((g) => (
                <Row
                  key={g.id}
                  lead={
                    <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded border border-light-outline-variant bg-light-surface-container-low text-label-sm">
                      GH
                    </span>
                  }
                  title={`@${g.login}`}
                  meta="GitHub · github.com"
                  onRemove={() => setPending({ kind: "github", id: g.id })}
                />
              ))
            )}
          </div>
          <div className="flex gap-gutter-xs">
            <Badge>GitLab · coming soon</Badge>
            <Badge>Bitbucket · coming soon</Badge>
          </div>
        </section>
      </Modal>

      {pending && (
        <ConfirmDialog
          title="Remove account?"
          message={
            pending.kind === "hf"
              ? "Remove this saved account? Its token will be deleted from this device's keychain. A GPU already running on it keeps billing until its time limit."
              : pending.kind === "cloud"
              ? "Remove this saved account? Its credentials will be deleted from this device's keychain."
              : "Unlink this GitHub account? Its token will be deleted from this device's keychain."
          }
          confirmLabel="Remove"
          onConfirm={handleConfirmRemove}
          onCancel={() => setPending(null)}
        />
      )}
    </>
  );
}
