import { useEffect, useState } from "react";
import { CircleStop, CreditCard } from "lucide-react";
import { estimateCostUsd, formatUsd } from "../lib/cost";
import { previewLocalSyncBack, syncLocalProjectBack, type SyncPreview } from "../lib/localProject";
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
  const [error, setError] = useState<string | null>(null);

  // Local-folder rentals can copy the VM's changes back before terminating.
  const local = rental.localProject ?? null;
  const [copyBack, setCopyBack] = useState(false);
  const [preview, setPreview] = useState<SyncPreview | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);

  useEffect(() => {
    if (!copyBack || preview || previewError) return;
    let cancelled = false;
    setChecking(true);
    previewLocalSyncBack(rental.id)
      .then((p) => {
        if (!cancelled) setPreview(p);
      })
      .catch((err) => {
        if (!cancelled) setPreviewError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setChecking(false);
      });
    return () => {
      cancelled = true;
    };
  }, [copyBack, preview, previewError, rental.id]);

  const rate = rental.hourlyRateUsd;
  const cost = estimateCostUsd(rental, now);
  const since = rental.launchedAt ?? rental.startedAt;
  const used = since ? formatElapsed(now - new Date(since).getTime()) : "—";

  async function terminate() {
    setStopping(true);
    setError(null);
    if (local && copyBack) {
      try {
        await syncLocalProjectBack(rental.id);
      } catch (err) {
        // The VM stays up so nothing is lost; the user can retry or skip the copy.
        setError(err instanceof Error ? err.message : String(err));
        setStopping(false);
        return;
      }
    }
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
            <Button
              variant="danger"
              disabled={stopping || (copyBack && (checking || previewError !== null))}
              onClick={terminate}
            >
              {stopping
                ? copyBack
                  ? "Copying & terminating…"
                  : "Terminating…"
                : copyBack
                  ? "Copy back & terminate VM"
                  : "Terminate VM"}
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

      {local && (
        <div className="flex flex-col gap-gutter-sm rounded border border-light-outline-variant p-gutter-md">
          <label className="inline-flex cursor-pointer items-center gap-gutter-sm">
            <input
              type="checkbox"
              className="accent-light-primary"
              checked={copyBack}
              disabled={stopping}
              onChange={(e) => {
                setCopyBack(e.target.checked);
                setPreview(null);
                setPreviewError(null);
              }}
            />
            <span className="text-label-md">Copy changes back to my local folder</span>
          </label>
          <p className="font-mono text-mono-sm text-light-on-surface-variant">{local.path}</p>
          {copyBack && (
            <div className="flex flex-col gap-gutter-xs text-body-sm">
              {checking && <p className="text-light-on-surface-variant">Checking the VM for changes…</p>}
              {previewError && <p className="text-error">{previewError}</p>}
              {preview &&
                (preview.changed === 0 ? (
                  <p className="text-light-on-surface-variant">No changes to copy back.</p>
                ) : (
                  <>
                    <p>
                      <strong>{preview.changed}</strong> {preview.changed === 1 ? "file" : "files"} will be
                      written to your local folder. Files that are newer on your machine are kept.
                    </p>
                    <ul className="m-0 max-h-32 list-none overflow-y-auto rounded-sm bg-light-surface-container-low p-gutter-sm font-mono text-mono-sm">
                      {preview.files.map((f) => (
                        <li key={f} className="truncate">
                          {f}
                        </li>
                      ))}
                      {preview.truncated && <li>…and more</li>}
                    </ul>
                  </>
                ))}
            </div>
          )}
        </div>
      )}
      {error && (
        <p className="rounded border border-error bg-error-container p-gutter-sm text-body-sm text-on-error-container">
          {error} The VM is still running.
        </p>
      )}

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
