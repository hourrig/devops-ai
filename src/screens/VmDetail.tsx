import { useEffect, useRef, useState } from "react";
import { useRentalState } from "../state/RentalContext";
import { isLive } from "../state/rentalReducer";
import { RentalStateChecklist } from "../components/RentalStateChecklist";
import { GpuPanel } from "../components/GpuPanel";
import { RemoteDesktopPanel } from "../components/RemoteDesktopPanel";
import { TerminalPanel } from "../components/TerminalPanel";
import { ProvisioningLogPanel } from "../components/ProvisioningLogPanel";
import { RentalTimer } from "../components/RentalTimer";
import { RentalActualCost, RentalCostEstimate } from "../components/RentalCost";
import { SpendCapModal } from "../components/SpendCapModal";
import { StopRentalModal } from "../components/StopRentalModal";
import { useMaxCap } from "../state/useMaxCap";
import { StopRentingButton } from "../components/StopRentingButton";
import { Badge, type Tone } from "../ui/Badge";
import { Button } from "../ui/Button";
import { ProviderLogo } from "../ui/ProviderLogo";
import { UnderlineTabs } from "../ui/Tabs";
import { RentalStatus, type Rental } from "../types/rental";

type Tab = "progress" | "desktop" | "terminal" | "vllm";

const TABS: { id: Tab; label: string }[] = [
  { id: "progress", label: "Progress" },
  { id: "desktop", label: "Desktop" },
  { id: "terminal", label: "Terminal" },
];
const GPU_TAB: { id: Tab; label: string } = { id: "vllm", label: "vLLM" };

function statusBadge(status: RentalStatus): { label: string; tone: Tone } {
  switch (status) {
    case RentalStatus.READY:
    case RentalStatus.RUNNING:
      return { label: "VNC Connected", tone: "success" };
    case RentalStatus.FAILED:
      return { label: "Failed", tone: "error" };
    case RentalStatus.STOPPING:
      return { label: "Stopping", tone: "warning" };
    default:
      return { label: "Provisioning", tone: "warning" };
  }
}

// One instance per rental, all kept mounted by WorkspaceScreen (the unselected
// ones just hidden) so a VM's VNC and SSH sessions stay connected while the
// user works in another.
export function VmDetail({ rental, visible }: { rental: Rental; visible: boolean }) {
  const { dispatch } = useRentalState();
  const live = isLive(rental);
  const [tab, setTab] = useState<Tab>(live ? "desktop" : "progress");
  const [logsOpen, setLogsOpen] = useState(false);
  const [desktopExpanded, setDesktopExpanded] = useState(false);
  const [capOpen, setCapOpen] = useState(false);
  const [stopOpen, setStopOpen] = useState(false);
  const [cap] = useMaxCap();
  // The terminal opens an SSH session, so it is only mounted once asked for.
  const [terminalOpened, setTerminalOpened] = useState(false);
  const wasLive = useRef(live);

  useEffect(() => {
    if (live && !wasLive.current) setTab("desktop");
    wasLive.current = live;
  }, [live]);

  function selectTab(next: Tab) {
    if (next === "terminal") setTerminalOpened(true);
    setTab(next);
  }

  function closeTerminal() {
    setTerminalOpened(false);
    setTab("progress");
  }

  const isGpu = rental.gpu != null;
  const tabs = isGpu ? [...TABS, GPU_TAB] : TABS;
  const badge = statusBadge(rental.status);
  const conn = rental.connection;

  return (
    <section className="flex min-h-0 flex-1 flex-col gap-gutter-md" hidden={!visible}>
      <div className="flex flex-none flex-wrap items-center justify-between gap-gutter-md rounded-lg border border-light-outline-variant bg-light-surface-container-lowest p-gutter-md">
        <div className="flex items-center gap-gutter-md">
          <ProviderLogo provider="aws" size="lg" />
          <div>
            <div className="flex items-center gap-gutter-sm">
              <h1 className="text-title-lg">{rental.githubRepo?.fullName ?? rental.projectName}</h1>
              <Badge tone={badge.tone}>{badge.label}</Badge>
            </div>
            <p className="font-mono text-mono-sm tabular-nums text-light-on-surface-variant">
              {rental.machineProfile}
              {conn && ` · vnc://${conn.publicIp}:${conn.vncPort}`}
              {isGpu && rental.vllmUrl && ` · vLLM ${rental.vllmUrl}`}
              {rental.startedAt && (
                <>
                  {" · "}
                  <RentalTimer since={rental.startedAt} />
                </>
              )}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-gutter-sm">
          <div className="rounded border border-light-outline-variant bg-light-surface-container-low px-gutter-md py-gutter-xs text-right">
            <span className="block text-label-sm text-light-on-surface-variant">Session cost</span>
            <span className="font-mono text-mono-md">
              <RentalCostEstimate rental={rental} />
              {!rental.launchedAt && "—"}
            </span>
          </div>
          {live && (
            <button
              type="button"
              onClick={() => setCapOpen(true)}
              className="cursor-pointer rounded border border-warning/30 bg-warning-container px-gutter-md py-gutter-xs text-left text-on-warning-container transition-opacity hover:opacity-90"
            >
              <span className="block text-label-sm">Max cap killswitch</span>
              <span className="font-mono text-mono-md tabular-nums">
                {cap.enabled ? `$${cap.amountUsd.toFixed(2)} USD` : "Disabled"}
              </span>
            </button>
          )}
          {rental.status !== RentalStatus.FAILED && <StopRentingButton rentalId={rental.id} />}
        </div>
      </div>

      <div className="flex flex-none items-center justify-between border-b border-light-outline-variant">
        <UnderlineTabs
          label="Rental view"
          items={tabs.map((t) => ({ ...t, disabled: t.id !== "progress" && !live }))}
          value={tab}
          onChange={selectTab}
        />
        {rental.launchedAt && (
          <div className="pb-gutter-sm">
            <RentalActualCost rental={rental} />
          </div>
        )}
      </div>

      <div
        className="min-h-0 flex-1 flex-col gap-gutter-md overflow-y-auto rounded-lg border border-light-outline-variant bg-light-surface-container-lowest p-gutter-lg"
        style={{ display: tab === "progress" ? "flex" : "none" }}
      >
        <RentalStateChecklist status={rental.status} rentalId={rental.id} gpu={isGpu} />
        {rental.status === RentalStatus.FAILED && (
          <>
            {rental.error && <p className="text-body-sm text-error">{rental.error}</p>}
            <div>
              <Button
                size="sm"
                onClick={() => dispatch({ type: "RENTAL_REMOVED", rentalId: rental.id })}
              >
                Dismiss
              </Button>
            </div>
          </>
        )}
        <div>
          <Button size="sm" pill={false} onClick={() => setLogsOpen((v) => !v)}>
            {logsOpen ? "Hide Logs" : "View Logs"}
          </Button>
        </div>
        {logsOpen && <ProvisioningLogPanel rentalId={rental.id} onClose={() => setLogsOpen(false)} />}
      </div>

      <div className="min-h-0 flex-1 flex-col" style={{ display: tab === "desktop" ? "flex" : "none" }}>
        <RemoteDesktopPanel
          rental={rental}
          expanded={desktopExpanded}
          onToggleExpand={() => setDesktopExpanded((v) => !v)}
        />
      </div>

      <div className="min-h-0 flex-1 flex-col" style={{ display: tab === "terminal" ? "flex" : "none" }}>
        {terminalOpened && <TerminalPanel rentalId={rental.id} onClose={closeTerminal} />}
      </div>
      {isGpu && (
        <div className="min-h-0 flex-1 flex-col" style={{ display: tab === "vllm" ? "flex" : "none" }}>
          {live && <GpuPanel rental={rental} />}
        </div>
      )}
      {capOpen && (
        <SpendCapModal
          rental={rental}
          onClose={() => setCapOpen(false)}
          onStopNow={() => {
            setCapOpen(false);
            setStopOpen(true);
          }}
        />
      )}
      {stopOpen && <StopRentalModal rental={rental} onClose={() => setStopOpen(false)} />}
    </section>
  );
}
