import { useState } from "react";
import { Shield, TriangleAlert } from "lucide-react";
import { estimateCostUsd, formatUsd } from "../lib/cost";
import { useMaxCap } from "../state/useMaxCap";
import { useNow } from "../state/useNow";
import type { Rental } from "../types/rental";
import { Button } from "../ui/Button";
import { Modal } from "../ui/Modal";

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <span className="block text-label-sm text-light-on-surface-variant">{label}</span>
      <span className="font-mono text-mono-md tabular-nums">{value}</span>
    </div>
  );
}

function timeLeft(hours: number): string {
  if (!Number.isFinite(hours) || hours <= 0) return "—";
  const h = Math.floor(hours);
  const m = Math.floor((hours - h) * 60);
  return `~${h}h ${m}m`;
}

// UI-only for now: edits the locally stored cap; the VM is not yet terminated
// automatically when it is reached.
export function SpendCapModal({
  rental,
  onClose,
  onStopNow,
}: {
  rental: Rental;
  onClose: () => void;
  onStopNow: () => void;
}) {
  const [cap, setCap] = useMaxCap();
  const now = useNow();
  const [enabled, setEnabled] = useState(cap.enabled);
  const [amount, setAmount] = useState(String(cap.amountUsd));

  const accrued = estimateCostUsd(rental, now) ?? 0;
  const rate = rental.hourlyRateUsd ?? null;
  const limit = enabled ? Number(amount) || 0 : 0;
  const pct = limit > 0 ? Math.min(100, Math.round((accrued / limit) * 100)) : 0;
  const hoursLeft = rate && limit > 0 ? (limit - accrued) / rate : NaN;

  function save() {
    const value = Number(amount);
    setCap({ enabled, amountUsd: Number.isFinite(value) && value > 0 ? value : cap.amountUsd });
    onClose();
  }

  return (
    <Modal
      alert
      title="Spend cap & killswitch"
      subtitle={`${rental.githubRepo?.fullName ?? rental.projectName} · ${rental.machineProfile} (AWS)`}
      icon={<Shield size={20} aria-hidden />}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" size="sm" onClick={onClose}>
            Dismiss
          </Button>
          <div className="flex items-center gap-gutter-sm">
            <Button variant="danger-outline" onClick={onStopNow}>
              Stop renting now
            </Button>
            <Button variant="primary" onClick={save}>
              Update cap
            </Button>
          </div>
        </>
      }
    >
      <div className="flex flex-col gap-gutter-xs rounded border border-warning/30 bg-warning-container p-gutter-md text-on-warning-container">
        <div className="flex items-center gap-gutter-xs text-label-lg">
          <TriangleAlert size={18} aria-hidden />
          {pct >= 80 ? "Approaching your max cap expense" : "Max cap killswitch"}
        </div>
        <p className="text-body-sm">
          Your active VM has accrued <span className="font-mono tabular-nums">~{formatUsd(accrued)}</span>
          {enabled && limit > 0 && (
            <>
              {" "}
              of your <span className="font-mono tabular-nums">{formatUsd(limit)}</span> spend cap
            </>
          )}
          {rate != null && (
            <>
              {" "}
              (<span className="font-mono tabular-nums">{formatUsd(rate)}/hr</span>)
            </>
          )}
          . Automatic termination at the cap is not enforced yet.
        </p>
      </div>

      <div className="flex flex-col gap-gutter-sm rounded border border-light-outline-variant bg-light-surface-container-low p-gutter-md">
        <div className="flex items-center justify-between text-label-sm text-light-on-surface-variant">
          <span>Spend cap usage ({pct}%)</span>
          <span className="font-mono text-mono-sm tabular-nums text-light-on-surface">
            ~{formatUsd(accrued)} / {enabled ? formatUsd(limit) : "no cap"} USD
          </span>
        </div>
        <div className="h-2 w-full overflow-hidden rounded-full bg-light-surface-container">
          <div className="h-full rounded-full bg-signal-orange" style={{ width: `${pct}%` }} />
        </div>
        <div className="grid grid-cols-3 gap-gutter-sm pt-gutter-xs">
          <Stat label="Accrued rent" value={`~${formatUsd(accrued)}`} />
          <Stat label="Hourly rate" value={rate != null ? `${formatUsd(rate)}/hr` : "—"} />
          <Stat label="Est. time left" value={enabled ? timeLeft(hoursLeft) : "—"} />
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-gutter-md rounded border border-light-outline-variant p-gutter-md">
        <label className="inline-flex cursor-pointer items-center gap-gutter-sm">
          <input
            type="checkbox"
            className="accent-light-primary"
            checked={enabled}
            onChange={(e) => setEnabled(e.target.checked)}
          />
          <span className="text-label-md">Enable max cap expense</span>
        </label>
        <div className="inline-flex items-center rounded border border-light-outline-variant bg-light-surface-container-low px-gutter-sm py-gutter-xs focus-within:border-light-on-surface">
          <span className="mr-gutter-xs font-mono text-mono-sm text-light-on-surface-variant">$</span>
          <input
            type="number"
            inputMode="decimal"
            min={1}
            step={1}
            aria-label="Max cap expense in USD"
            disabled={!enabled}
            value={amount}
            onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ""))}
            className="w-20 border-0 bg-transparent p-0 font-mono text-mono-sm tabular-nums focus:outline-none disabled:opacity-50"
          />
          <span className="ml-gutter-xs font-mono text-mono-sm text-light-on-surface-variant">USD</span>
        </div>
      </div>
    </Modal>
  );
}
