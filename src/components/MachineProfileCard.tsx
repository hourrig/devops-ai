import { useEffect, useState } from "react";
import { useRentalState } from "../state/RentalContext";
import type { InstanceTypeOption } from "../types/rental";
import { Card } from "../ui/Card";
import { cx } from "../ui/cx";
import { PROVIDER_NAMES, ProviderLogo } from "../ui/ProviderLogo";
import { SegmentedTabs } from "../ui/Tabs";

type MachineTab = "vm" | "gpu";

const TABS: { id: MachineTab; label: string }[] = [
  { id: "vm", label: "VMs" },
  { id: "gpu", label: "GPU VMs" },
];

const TAB_DESCRIPTIONS: Record<MachineTab, string> = {
  vm: "Your cloud workstation. Good for coding, building, testing and running the Android emulator.",
  gpu: "For graphics-related workloads such as creating AI videos. vLLM comes set up; install your video tools yourself and stop vLLM first to free GPU memory. The remote desktop itself is still drawn by the CPU.",
};

function tabOf(option: InstanceTypeOption | undefined): MachineTab {
  return option?.gpu ? "gpu" : "vm";
}

function formatMemory(gib: number): string {
  return Number.isInteger(gib) ? `${gib}` : gib.toFixed(1);
}

function formatPrice(option: InstanceTypeOption): string {
  if (option.hourlyUsd == null) return "price unknown";
  const approx = option.priceSource === "fallback" ? "~" : "";
  return `${approx}$${option.hourlyUsd.toFixed(3)}/hr`;
}

// Lists the instance types the selected account's region offers that can run
// the Android emulator (backend: `list_instance_types`), split into CPU and GPU
// tabs, cheapest first, and preselects the cheapest.
export function MachineProfileCard({
  onSelectionChange,
}: {
  // The full option behind the selected id, so the setup screen can tell a GPU
  // machine from a CPU one without loading the list itself.
  onSelectionChange?: (option: InstanceTypeOption | null) => void;
}) {
  const { state, dispatch, rentalService } = useRentalState();
  const accountId = state.selectedAccountId;
  const [options, setOptions] = useState<InstanceTypeOption[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<MachineTab>("vm");

  useEffect(() => {
    onSelectionChange?.(options.find((o) => o.instanceType === state.selectedMachineProfileId) ?? null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [options, state.selectedMachineProfileId]);

  useEffect(() => {
    if (!accountId) {
      setOptions([]);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    rentalService
      .listInstanceTypes(accountId)
      .then((list) => {
        if (cancelled) return;
        setOptions(list);
        const current = state.selectedMachineProfileId;
        const kept = list.find((o) => o.instanceType === current);
        if (kept) {
          setTab(tabOf(kept));
        } else {
          // Default to the cheapest machine that is not a (pricey) GPU one.
          const first = list.find((o) => !o.gpu) ?? list[0];
          setTab(tabOf(first));
          dispatch({ type: "MACHINE_PROFILE_SELECTED", machineProfileId: first?.instanceType ?? null });
        }
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setOptions([]);
        setError(err instanceof Error ? err.message : String(err));
        dispatch({ type: "MACHINE_PROFILE_SELECTED", machineProfileId: null });
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // Refetch only when the account changes; the selection is handled above.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accountId, rentalService]);

  const visible = options.filter((o) => tabOf(o) === tab);

  // Selects the tab's cheapest machine, so a hidden one is never rented.
  function showTab(next: MachineTab) {
    if (next === tab) return;
    setTab(next);
    const cheapest = options.find((o) => tabOf(o) === next);
    dispatch({ type: "MACHINE_PROFILE_SELECTED", machineProfileId: cheapest?.instanceType ?? null });
  }

  return (
    <Card title="Machine" aside="Billed per hour by your cloud provider">
      {!accountId ? (
        <p className="text-body-sm text-light-on-surface-variant">
          Select an account to see available machines.
        </p>
      ) : loading ? (
        <p className="text-body-sm text-light-on-surface-variant">
          Loading machines…
        </p>
      ) : error ? (
        <p className="text-body-sm text-error">Could not load machines: {error}</p>
      ) : (
        <>
          <SegmentedTabs label="Machine type" items={TABS} value={tab} onChange={showTab} />
          <p className="text-body-sm text-light-on-surface-variant">{TAB_DESCRIPTIONS[tab]}</p>
          {visible.length === 0 ? (
            <p className="text-body-sm text-light-on-surface-variant">
              {tab === "gpu"
                ? "No GPU machines are available in this account's region."
                : "No machines without a GPU are available in this account's region."}
            </p>
          ) : (
            <div
              role="radiogroup"
              aria-label="Machine"
              className="max-h-80 divide-y divide-light-outline-variant overflow-y-auto rounded border border-light-outline-variant"
            >
              {visible.map((option) => {
                const selected = option.instanceType === state.selectedMachineProfileId;
                return (
                  <label
                    key={option.instanceType}
                    className={cx(
                      "flex cursor-pointer items-center justify-between gap-gutter-md px-gutter-md py-gutter-sm transition-colors duration-100",
                      selected
                        ? "bg-light-primary-container/50"
                        : "bg-light-surface-container-lowest hover:bg-light-surface-container-low",
                    )}
                  >
                    <div className="flex min-w-0 items-center gap-gutter-sm">
                      <input
                        type="radio"
                        name="machine-profile"
                        className="accent-light-primary"
                        value={option.instanceType}
                        checked={selected}
                        onChange={() =>
                          dispatch({
                            type: "MACHINE_PROFILE_SELECTED",
                            machineProfileId: option.instanceType,
                          })
                        }
                      />
                      <ProviderLogo provider="aws" />
                      <div className="flex flex-col">
                        <span className="font-mono text-mono-md">{option.instanceType}</span>
                        <span className="text-label-sm text-light-on-surface-variant">
                          {option.gpu
                            ? `${option.gpu.name} · ${formatMemory(option.gpu.vramGib)} GB VRAM`
                            : PROVIDER_NAMES.aws}
                        </span>
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-gutter-lg font-mono text-mono-sm tabular-nums">
                      <span>{option.vcpus} CPU</span>
                      <span>{formatMemory(option.memoryGib)} GB RAM</span>
                      <span className="min-w-20 text-right font-medium">{formatPrice(option)}</span>
                    </div>
                  </label>
                );
              })}
            </div>
          )}
        </>
      )}
    </Card>
  );
}
