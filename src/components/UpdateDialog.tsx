import { Download, TriangleAlert } from "lucide-react";
import { isLive } from "../state/rentalReducer";
import { useRentalState } from "../state/RentalContext";
import { useUpdater } from "../state/UpdateContext";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { Modal } from "../ui/Modal";

export function UpdateDialog() {
  const { dialogOpen, update, currentVersion, phase, percent, error, install, later, skip } = useUpdater();
  const { state } = useRentalState();
  const liveRentals = Object.values(state.rentals).filter(isLive).length;

  if (!dialogOpen || !update) return null;
  const downloading = phase === "downloading";

  return (
    <Modal
      size="md"
      title="Update available"
      subtitle={`Version ${update.version}${currentVersion ? ` (you have ${currentVersion})` : ""}`}
      icon={<Download size={20} aria-hidden />}
      onClose={downloading ? () => {} : later}
      footer={
        <>
          <Button variant="ghost" size="sm" disabled={downloading} onClick={skip}>
            Skip this version
          </Button>
          <div className="flex items-center gap-gutter-sm">
            <Button variant="outline" disabled={downloading} onClick={later}>
              Later
            </Button>
            <Button variant="primary" disabled={downloading} onClick={() => void install()}>
              {downloading ? "Updating…" : "Update now"}
            </Button>
          </div>
        </>
      }
    >
      {update.body && (
        <div className="flex flex-col gap-gutter-xs">
          <Badge className="self-start">Release notes</Badge>
          <pre className="m-0 max-h-48 overflow-y-auto whitespace-pre-wrap rounded border border-light-outline-variant bg-light-surface-container-low p-gutter-md font-sans text-body-sm">
            {update.body}
          </pre>
        </div>
      )}

      {liveRentals > 0 && (
        <div className="flex gap-gutter-sm rounded border border-warning/30 bg-warning-container p-gutter-md text-on-warning-container">
          <TriangleAlert size={18} className="mt-0.5 shrink-0" aria-hidden />
          <p className="text-body-sm">
            The app restarts to finish the update, so open desktop and terminal sessions will
            disconnect. Your {liveRentals === 1 ? "VM keeps" : "VMs keep"} running and reconnect when
            the app reopens.
          </p>
        </div>
      )}

      {downloading && (
        <div className="flex flex-col gap-gutter-xs">
          <div className="h-2 w-full overflow-hidden rounded-full bg-light-surface-container">
            <div
              className="h-full rounded-full bg-signal-orange transition-[width] duration-100"
              style={{ width: `${percent ?? 5}%` }}
            />
          </div>
          <p className="font-mono text-mono-sm tabular-nums text-light-on-surface-variant">
            {percent === null ? "Downloading…" : `Downloading ${percent}%`}
          </p>
        </div>
      )}
      {error && <p className="text-body-sm text-error">{error}</p>}
    </Modal>
  );
}
