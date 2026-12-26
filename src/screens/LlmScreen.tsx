import { useEffect, useState } from "react";
import { Play } from "lucide-react";
import { AccountPicker } from "../components/AccountPicker";
import { AwsDeployment } from "../components/llm/AwsDeployment";
import { GpuList, type GpuRow } from "../components/llm/GpuList";
import { HfDeployment } from "../components/llm/HfDeployment";
import { ModelSearch } from "../components/llm/ModelSearch";
import { DEFAULT_VOLUME_GB, gpuHourlyUsd, isValidHfToken } from "../lib/gpu";
import {
  API_TYPES,
  blockReason,
  hfHardware,
  hfLlmLogs,
  hfLlmStart,
  isActive,
  LLM_TIME_LIMITS,
  maxCost,
  type HfHardware,
} from "../lib/llm";
import { useRentalState } from "../state/RentalContext";
import { rentalForKey } from "../state/rentalReducer";
import { useLlmJob } from "../state/useLlmJob";
import type { InstanceTypeOption } from "../types/rental";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { Card } from "../ui/Card";
import { Field, Input, Select } from "../ui/Field";

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

// The detail pane of an LLM API project: the setup form, or the deployment
// once one is running.
export function LlmScreen({ onOpenAccounts }: { onOpenAccounts: () => void }) {
  const { state } = useRentalState();
  const project = state.selectedLlmProject!;
  const hfAccountId = state.selectedHfAccountId;
  const rental = rentalForKey(state.rentals, state.selectedRepoKey);
  const hf = useLlmJob(rental ? null : hfAccountId, project.id, state.apiType);
  const hfRunning = !rental && hfAccountId !== null && isActive(hf.job);

  return (
    <section className="min-h-0 flex-1 overflow-y-auto">
      <div className="flex max-w-3xl flex-col gap-gutter-lg">
        <div className="flex items-center gap-gutter-sm border-b border-light-outline-variant pb-gutter-md">
          <h1 className="text-headline-lg">{project.name}</h1>
          <Badge>LLM with REST API</Badge>
        </div>

        {rental ? (
          <AwsDeployment key={rental.id} rental={rental} />
        ) : hfRunning && isActive(hf.job) ? (
          <HfDeployment
            key={hf.job.id}
            job={hf.job}
            accountId={hfAccountId}
            projectId={project.id}
            model={state.llmModel}
            refresh={hf.refresh}
            onStopped={() => {
              hf.setJob(null);
              void hf.refresh();
            }}
          />
        ) : (
          <Setup
            onOpenAccounts={onOpenAccounts}
            checking={hfAccountId !== null && !hf.loaded}
            pollError={hfAccountId ? hf.error : null}
            failedJobId={hfAccountId && hf.job?.state === "failed" ? hf.job.id : null}
            onStarted={hf.setJob}
          />
        )}
        {state.error && <p className="text-body-sm text-error">{state.error}</p>}
      </div>
    </section>
  );
}

function Setup({
  onOpenAccounts,
  checking,
  pollError,
  failedJobId,
  onStarted,
}: {
  onOpenAccounts: () => void;
  checking: boolean;
  pollError: string | null;
  failedJobId: string | null;
  onStarted: ReturnType<typeof useLlmJob>["setJob"];
}) {
  const { state, dispatch, rentalService } = useRentalState();
  const project = state.selectedLlmProject!;
  const hfAccountId = state.selectedHfAccountId;
  const awsAccountId = hfAccountId ? null : state.selectedAccountId;
  const { llmModel, llmModelBytes, llmModelGated, llmTimeLimitMinutes: limit } = state;

  const [hardware, setHardware] = useState<HfHardware[]>([]);
  const [instances, setInstances] = useState<InstanceTypeOption[]>([]);
  const [loadingGpus, setLoadingGpus] = useState(false);
  const [gpuError, setGpuError] = useState<string | null>(null);
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [failedLog, setFailedLog] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setGpuError(null);
    setHardware([]);
    setInstances([]);
    if (!hfAccountId && !awsAccountId) return;
    setLoadingGpus(true);
    const load = hfAccountId
      ? hfHardware().then((list) => {
          if (!cancelled) setHardware(list);
        })
      : rentalService.listInstanceTypes(awsAccountId!).then((list) => {
          if (!cancelled) setInstances(list.filter((o) => o.gpu));
        });
    load
      .catch((err) => {
        if (!cancelled) setGpuError(message(err));
      })
      .finally(() => {
        if (!cancelled) setLoadingGpus(false);
      });
    return () => {
      cancelled = true;
    };
  }, [hfAccountId, awsAccountId, rentalService]);

  const rows: GpuRow[] = hfAccountId
    ? hardware.map((h) => ({
        id: h.name,
        label: h.label,
        detail: `${h.gpuCount} GPU · ${h.vramGb} GB VRAM · ${h.availability}`,
        vramGb: h.vramGb / h.gpuCount,
        usdPerHour: h.usdPerHour,
      }))
    : instances.map((o) => ({
        id: o.instanceType,
        label: o.instanceType,
        detail: `${o.gpu!.name} · ${o.gpu!.vramGib} GB VRAM`,
        vramGb: o.gpu!.vramGib,
        usdPerHour: gpuHourlyUsd(o, DEFAULT_VOLUME_GB),
      }));
  const selectedId = hfAccountId ? state.llmFlavor : state.selectedMachineProfileId;
  const chosen = rows.find((r) => r.id === selectedId);
  const tokenOk = token === "" || isValidHfToken(token);
  const blocked = blockReason(
    llmModel,
    state.llmModelTask,
    hfAccountId !== null,
    chosen?.id ?? null,
  );
  const canStart =
    llmModel !== "" && !blocked && chosen !== undefined && tokenOk && !busy && !checking;

  function selectGpu(id: string) {
    if (hfAccountId) dispatch({ type: "LLM_SETTINGS_CHANGED", settings: { llmFlavor: id } });
    else dispatch({ type: "MACHINE_PROFILE_SELECTED", machineProfileId: id });
  }

  async function start() {
    setBusy(true);
    setError(null);
    try {
      if (hfAccountId) {
        onStarted(
          await hfLlmStart({
            accountId: hfAccountId,
            projectId: project.id,
            apiType: state.apiType,
            model: llmModel,
            task: state.llmModelTask,
            gated: llmModelGated,
            flavor: chosen!.id,
            timeLimitMinutes: limit,
          }),
        );
      } else {
        const rental = await rentalService.createRental({
          accountId: awsAccountId!,
          machineProfile: chosen!.id,
          projectName: project.name,
          // Ansible needs a login for the server; this app never uses it.
          vmUsername: "llmadmin",
          vmPassword: crypto.randomUUID(),
          ides: [],
          tools: [],
          gpu: {
            model: llmModel,
            task: state.llmModelTask ?? undefined,
            timeLimitMinutes: limit,
            volumeGb: DEFAULT_VOLUME_GB,
            hfToken: token || undefined,
          },
          llmProjectId: project.id,
        });
        dispatch({ type: "RENTAL_CREATED", rental });
      }
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <AccountPicker onManageAccounts={onOpenAccounts} allowHuggingFace />
      {hfAccountId && (
        <p className="rounded border border-light-outline-variant bg-light-surface-container-low px-gutter-md py-gutter-sm text-body-sm">
          Uses HF Jobs to run the LLM and serve it over an API.
        </p>
      )}

      {failedJobId && (
        <Card title="The last deployment failed">
          <Button
            className="self-start"
            onClick={() =>
              void hfLlmLogs(hfAccountId!, failedJobId)
                .then(setFailedLog)
                .catch((err) => setError(message(err)))
            }
          >
            Show its logs
          </Button>
          {failedLog !== null && (
            <pre className="max-h-64 overflow-auto rounded bg-terminal-bg p-gutter-sm font-mono text-label-sm text-terminal-ink">
              {failedLog}
            </pre>
          )}
        </Card>
      )}

      <ModelSearch
        selected={llmModel}
        onSelect={(m) =>
          dispatch({
            type: "LLM_SETTINGS_CHANGED",
            settings: { llmModel: m.id, llmModelBytes: m.sizeBytes, llmModelGated: m.gated, llmModelTask: m.task },
          })
        }
      />

      {blocked && (
        <p className="rounded border border-warning/30 bg-warning-container px-gutter-md py-gutter-sm text-body-sm text-on-warning-container">
          {blocked}
        </p>
      )}

      <Card title="API type">
        {API_TYPES.map((api) => (
          <label key={api.id} className="inline-flex items-center gap-gutter-sm">
            <input
              type="checkbox"
              className="accent-light-primary"
              disabled={!api.available}
              checked={state.apiType === api.id}
              // One API type per deployment: ticking one clears the other.
              onChange={() =>
                dispatch({ type: "LLM_SETTINGS_CHANGED", settings: { apiType: api.id } })
              }
            />
            <span className={api.available ? "text-body-md" : "text-body-md opacity-50"}>
              {api.label}
            </span>
            {!api.available && <Badge>Coming soon</Badge>}
          </label>
        ))}
      </Card>

      <Card title="GPU VMs">
        {!hfAccountId && !awsAccountId ? (
          <p className="text-body-sm text-light-on-surface-variant">Select an account to see GPUs.</p>
        ) : loadingGpus ? (
          <p className="text-body-sm text-light-on-surface-variant">Loading GPUs…</p>
        ) : gpuError ? (
          <p className="text-body-sm text-error">Could not load GPUs: {gpuError}</p>
        ) : rows.length === 0 ? (
          <p className="text-body-sm text-light-on-surface-variant">
            No GPU machines are available in this account's region.
          </p>
        ) : (
          <GpuList
            provider={hfAccountId ? "huggingface" : "aws"}
            rows={rows}
            selected={selectedId}
            modelBytes={llmModelBytes}
            onSelect={selectGpu}
          />
        )}

        {llmModelGated && (
          <p className="text-body-sm text-warning">
            This model is gated: accept its terms on its Hugging Face page first.
          </p>
        )}
        {llmModelGated && !hfAccountId && (
          <Field label="Hugging Face token, to download the model">
            <Input type="password" value={token} onChange={(e) => setToken(e.target.value)} />
          </Field>
        )}

        <div className="flex flex-wrap items-end justify-between gap-gutter-md">
          <Field label="Stop automatically after">
            <Select
              value={limit}
              onChange={(e) =>
                dispatch({
                  type: "LLM_SETTINGS_CHANGED",
                  settings: { llmTimeLimitMinutes: Number(e.target.value) },
                })
              }
            >
              {LLM_TIME_LIMITS.map((m) => (
                <option key={m} value={m}>
                  {m < 60 ? `${m} minutes` : `${m / 60} hour${m > 60 ? "s" : ""}`}
                </option>
              ))}
            </Select>
          </Field>
          <p className="text-body-sm text-light-on-surface-variant">
            {chosen?.usdPerHour != null &&
              `Costs up to $${maxCost(chosen.usdPerHour, limit).toFixed(2)}.`}
          </p>
          <Button variant="primary" size="lg" disabled={!canStart} onClick={() => void start()}>
            <Play size={18} aria-hidden />
            {busy ? "Starting…" : "Start renting"}
          </Button>
        </div>
        {llmModel === "" && (
          <p className="text-body-sm text-light-on-surface-variant">Pick a model to start.</p>
        )}
        {checking && !pollError && (
          <p className="text-body-sm text-light-on-surface-variant">
            Checking for a running deployment…
          </p>
        )}
        {(error ?? pollError) && <p className="text-body-sm text-error">{error ?? pollError}</p>}
      </Card>
    </>
  );
}
