import { useEffect, useState } from "react";
import { useRentalState } from "../state/RentalContext";
import type { InstanceTypeOption } from "../types/rental";
import { Card } from "../ui/Card";
import { cx } from "../ui/cx";
import { PROVIDER_NAMES, ProviderLogo } from "../ui/ProviderLogo";

function formatMemory(gib: number): string {
  return Number.isInteger(gib) ? `${gib}` : gib.toFixed(1);
}

function formatPrice(option: InstanceTypeOption): string {
  if (option.hourlyUsd == null) return "price unknown";
  const approx = option.priceSource === "fallback" ? "~" : "";
  return `${approx}$${option.hourlyUsd.toFixed(3)}/hr`;
}

// Lists the instance types the selected account's region offers that can run
// the Android emulator (backend: `list_instance_types`), cheapest first, and
// preselects the cheapest.
export function MachineProfileCard() {
  const { state, dispatch, rentalService } = useRentalState();
  const accountId = state.selectedAccountId;
  const [options, setOptions] = useState<InstanceTypeOption[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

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
        if (!list.some((o) => o.instanceType === current)) {
          dispatch({ type: "MACHINE_PROFILE_SELECTED", machineProfileId: list[0]?.instanceType ?? null });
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

  return (
    <Card title="Machine" aside="Billed per hour by your cloud provider">
      {!accountId ? (
        <p className="text-body-sm text-light-on-surface-variant">
          Select an account to see available machines.
        </p>
      ) : loading ? (
        <p className="text-body-sm text-light-on-surface-variant">
          Loading machines that can run the Android emulator…
        </p>
      ) : error ? (
        <p className="text-body-sm text-error">Could not load machines: {error}</p>
      ) : (
        <div
          role="radiogroup"
          aria-label="Machine"
          className="max-h-80 divide-y divide-light-outline-variant overflow-y-auto rounded border border-light-outline-variant"
        >
          {options.map((option) => {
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
                      {PROVIDER_NAMES.aws}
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
    </Card>
  );
}
