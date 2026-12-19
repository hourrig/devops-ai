import { useState } from "react";
import { CircleStop, CreditCard } from "lucide-react";
import { estimateCostUsd, formatUsd } from "../lib/cost";
import { formatElapsed } from "../lib/time";
import { useRentalState } from "../state/RentalContext";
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

// Terminating releases the VM. "Keep instance alive" simply closes the dialog:
// the VM keeps running (and billing) and stays under Rentals.
export function StopRentalModal({ rental, onClose }: { rental: Rental; onClose: () => void }) {
  const { dispatch, rentalService } = useRentalState();
  const now = useNow();
  const [stopping, setStopping] = useState(false);

  const rate = rental.hourlyRateUsd;
  const cost = estimateCostUsd(rental, now);
  const since = rental.launchedAt ?? rental.startedAt;
  const used = since ? formatElapsed(now - new Date(since).getTime()) : "—";

  async function terminate() {
    setStopping(true);
    try {
      await rentalService.stopRental(rental.id);
      // useRentalSync's polling carries the STOPPING -> RELEASED transition.
      onClose();
    } catch (err) {
      setStopping(false);
      onClose();
      dispatch({ type: "RENTAL_ERROR", error: err instanceof Error ? err.message : String(err) });
    }
  }

  return (
    <Modal
      alert
      title="Stop renting this VM?"
      subtitle={`${rental.githubRepo?.fullName ?? rental.projectName} · ${rental.machineProfile} (AWS)`}
      icon={<CircleStop size={20} aria-hidden />}
      onClose={onClose}
      footer={
        <>
          <Button variant="ghost" size="sm" onClick={onClose}>
            Cancel
          </Button>
          <div className="flex items-center gap-gutter-sm">
            <Button variant="outline" onClick={onClose}>
              Keep instance alive
            </Button>
            <Button variant="danger" disabled={stopping} onClick={terminate}>
              {stopping ? "Terminating…" : "Terminate VM"}
            </Button>
          </div>
        </>
      }
    >
      <div className="flex flex-col gap-gutter-xs rounded border border-warning/30 bg-warning-container p-gutter-md text-on-warning-container">
        <div className="flex items-center gap-gutter-xs text-label-lg">
          <CreditCard size={18} aria-hidden />
          Cloud provider billing warning
        </div>
        <p className="text-body-sm">
          Choosing <strong>Keep instance alive</strong> leaves your VM running.{" "}
          {rate != null ? (
            <>
              Amazon Web Services will keep charging{" "}
              <span className="font-mono tabular-nums">{formatUsd(rate)}/hr</span>
            </>
          ) : (
            "Amazon Web Services will keep charging the hourly rate"
          )}{" "}
          until you terminate it.
        </p>
      </div>

      <div className="grid grid-cols-3 gap-gutter-sm rounded border border-light-outline-variant bg-light-surface-container-low p-gutter-md">
        <Stat label="Time used" value={used} />
        <Stat label="Hourly rate" value={rate != null ? `${formatUsd(rate)}/hr` : "—"} />
        <Stat label="Accrued so far" value={cost != null ? `~${formatUsd(cost)}` : "—"} />
      </div>

      <div className="flex flex-col gap-gutter-xs text-body-sm text-light-on-surface-variant">
        <p>
          <strong className="text-light-on-surface">Keep instance alive:</strong> closes this dialog and
          leaves the VM running so you can keep working.
        </p>
        <p>
          <strong className="text-light-on-surface">Terminate VM:</strong> destroys the instance, cleans
          up SSH/VNC firewall rules, and stops all hourly charges.
        </p>
      </div>
    </Modal>
  );
}
