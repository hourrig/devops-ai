import { useState } from "react";
import { MachineProfileCard } from "../components/MachineProfileCard";
import {
  GpuSettingsCard,
  gpuSettingsValid,
  toGpuRequest,
} from "../components/GpuSettingsCard";
import { IdePicker } from "../components/IdePicker";
import { ToolchainPicker } from "../components/ToolchainPicker";
import { AccountPicker } from "../components/AccountPicker";
import { VmCredentialsForm } from "../components/VmCredentialsForm";
import { useRentalState } from "../state/RentalContext";
import { isValidToolVersion, PROJECT_KIND_LABELS } from "../types/project";
import { Play } from "lucide-react";
import { useMaxCap } from "../state/useMaxCap";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { Card } from "../ui/Card";
import { cx } from "../ui/cx";
import type { CreateRentalRequest, InstanceTypeOption } from "../types/rental";

// Detail pane for a repo with no rental yet: configure and start one.
export function RepoSetup({ onOpenAccounts }: { onOpenAccounts: () => void }) {
  const { state, dispatch, rentalService } = useRentalState();
  const [starting, setStarting] = useState(false);
  const [machine, setMachine] = useState<InstanceTypeOption | null>(null);
  const { gpuSettings } = state;
  const gpuMachine = machine?.gpu ? machine : null;
  const selection = state.selectedGithubRepo;
  const local = state.selectedLocalProject;
  if (!selection && !local) return null;

  const hasVmCredentials = state.vmUsername.trim() !== "" && state.vmPassword !== "";
  const hasValidTools = state.selectedTools.every((t) => isValidToolVersion(t.version));
  const canStart =
    hasValidTools &&
    state.selectedAccountId !== null &&
    state.selectedMachineProfileId !== null &&
    hasVmCredentials &&
    (!gpuMachine || gpuSettingsValid(gpuSettings)) &&
    !starting;

  async function handleStartRenting() {
    if (!state.selectedAccountId || !state.selectedMachineProfileId) return;

    const request: CreateRentalRequest = {
      accountId: state.selectedAccountId,
      machineProfile: state.selectedMachineProfileId,
      projectName: selection ? selection.repo.name : local!.name,
      vmUsername: state.vmUsername,
      vmPassword: state.vmPassword,
      githubRepo: selection
        ? {
            githubAccountId: selection.accountId,
            repoName: selection.repo.name,
            fullName: selection.repo.fullName,
            cloneUrl: selection.repo.cloneUrl,
            defaultBranch: selection.repo.defaultBranch,
          }
        : undefined,
      localProject: local ?? undefined,
      ides: state.selectedIdes,
      tools: state.selectedTools,
      gpu: gpuMachine ? toGpuRequest(gpuSettings) : undefined,
    };

    setStarting(true);
    try {
      const rental = await rentalService.createRental(request);
      dispatch({ type: "RENTAL_CREATED", rental });
    } catch (err) {
      dispatch({
        type: "RENTAL_ERROR",
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setStarting(false);
    }
  }

  const kindLabel = state.projectKind ? PROJECT_KIND_LABELS[state.projectKind] : null;

  return (
    <section className="min-h-0 flex-1 overflow-y-auto">
      <div className="flex max-w-3xl flex-col gap-gutter-lg">
        <div className="flex flex-col gap-gutter-xs border-b border-light-outline-variant pb-gutter-md">
          <div className="flex items-center gap-gutter-sm">
            <h1 className="text-headline-lg">{selection ? selection.repo.fullName : local!.name}</h1>
            <Badge>
              {selection ? `GitHub · ${selection.repo.private ? "Private" : "Public"}` : "Local folder"}
              {kindLabel ? ` · ${kindLabel}` : ""}
            </Badge>
          </div>
          <p className="text-body-sm text-light-on-surface-variant">
            {local
              ? `Your folder (${local.path}) is copied to the VM when you start renting.`
              : "Configure your remote VM environment and connect over encrypted VNC."}
          </p>
        </div>

        <IdePicker />
        <ToolchainPicker />
        <AccountPicker onManageAccounts={onOpenAccounts} />
        <MachineProfileCard onSelectionChange={setMachine} />
        {gpuMachine && (
          <GpuSettingsCard
            option={gpuMachine}
            settings={gpuSettings}
            onChange={(settings) => dispatch({ type: "GPU_SETTINGS_CHANGED", settings })}
          />
        )}

        <Card className="gap-gutter-md">
          <div className="flex flex-wrap items-end justify-between gap-gutter-md">
            <VmCredentialsForm />
            <Button variant="primary" size="lg" disabled={!canStart} onClick={handleStartRenting}>
              <Play size={18} aria-hidden />
              {starting ? "Starting…" : "Start renting"}
            </Button>
          </div>
          <MaxCapControl />
          {state.error && <p className="text-body-sm text-error">{state.error}</p>}
        </Card>
      </div>
    </section>
  );
}

// Killswitch setting (UI-only for now, see state/useMaxCap).
function MaxCapControl() {
  const [cap, setCap] = useMaxCap();
  return (
    <div className="flex flex-wrap items-center justify-between gap-gutter-md border-t border-light-outline-variant pt-gutter-md">
      <label className="inline-flex cursor-pointer items-center gap-gutter-sm">
        <input
          type="checkbox"
          className="accent-light-primary"
          checked={cap.enabled}
          onChange={(e) => setCap({ ...cap, enabled: e.target.checked })}
        />
        <div className="flex flex-col">
          <span className="text-label-md">Enable max cap expense (killswitch)</span>
          <span className="text-body-sm text-light-on-surface-variant">
            Warn you while working and auto-terminate the VM if rent reaches this limit.
          </span>
        </div>
      </label>
      <div className={cx("flex items-center gap-gutter-xs", !cap.enabled && "opacity-50")}>
        <span className="text-label-md text-light-on-surface-variant">Max cap</span>
        <div className="inline-flex items-center rounded border border-light-outline-variant bg-light-surface-container-low px-gutter-sm py-gutter-xs focus-within:border-light-on-surface">
          <span className="mr-gutter-xs font-mono text-mono-sm text-light-on-surface-variant">$</span>
          <input
            type="number"
            inputMode="decimal"
            min={1}
            step={1}
            aria-label="Max cap expense in USD"
            disabled={!cap.enabled}
            value={cap.amountUsd}
            onChange={(e) => {
              const amount = Number(e.target.value);
              if (Number.isFinite(amount) && amount >= 0) setCap({ ...cap, amountUsd: amount });
            }}
            className="w-20 border-0 bg-transparent p-0 font-mono text-mono-sm tabular-nums focus:outline-none"
          />
          <span className="ml-gutter-xs font-mono text-mono-sm text-light-on-surface-variant">USD</span>
        </div>
      </div>
    </div>
  );
}
