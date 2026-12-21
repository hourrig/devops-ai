import { useState } from "react";
import { Clock } from "lucide-react";
import { RentalStatus, type Rental } from "../types/rental";
import { Button } from "../ui/Button";

// Tells the user that a GPU rental ended because its time limit ran out, which
// is the machine doing what it was asked, not a failure.
export function AutoStoppedBanner({
  rentals,
  onDismiss,
}: {
  rentals: Rental[];
  onDismiss: (id: string) => void;
}) {
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const stopped = rentals.filter(
    (r) => r.status === RentalStatus.RELEASED && r.autoStopped && !hidden.has(r.id),
  );
  if (stopped.length === 0) return null;

  return (
    <div className="mb-gutter-md flex flex-col gap-gutter-sm">
      {stopped.map((rental) => (
        <div
          key={rental.id}
          role="status"
          className="flex items-center justify-between gap-gutter-md rounded border border-warning/30 bg-warning-container p-gutter-md text-on-warning-container"
        >
          <div className="flex items-start gap-gutter-sm">
            <Clock size={18} className="mt-0.5 shrink-0" aria-hidden />
            <p className="text-body-sm">
              <strong>{rental.githubRepo?.fullName ?? rental.projectName}</strong> stopped
              automatically at its time limit
              {rental.stoppedAt ? ` (${new Date(rental.stoppedAt).toLocaleString()})` : ""}. The
              machine and its disk were deleted, so nothing is still billing.
            </p>
          </div>
          <Button
            size="sm"
            onClick={() => {
              setHidden(new Set(hidden).add(rental.id));
              onDismiss(rental.id);
            }}
          >
            Dismiss
          </Button>
        </div>
      ))}
    </div>
  );
}
