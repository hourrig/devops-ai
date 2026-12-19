import { Settings } from "lucide-react";
import { Button } from "../ui/Button";
import { useRentalState } from "../state/RentalContext";
import { isLive } from "../state/rentalReducer";

export function AppHeader({ onOpenSettings }: { onOpenSettings: () => void }) {
  const { state } = useRentalState();
  const active = Object.values(state.rentals).filter(isLive).length;

  return (
    <header className="flex h-11 shrink-0 items-center justify-between border-b border-light-outline-variant bg-light-surface-container-low px-gutter-md">
      <div className="flex items-center gap-gutter-xs">
        <span className="inline-block h-2.5 w-2.5 rounded-sm bg-signal-orange" aria-hidden />
        <span className="text-title-md">HourRig</span>
      </div>
      <div className="flex items-center gap-gutter-md">
        <span className="inline-flex items-center gap-gutter-xs rounded-full border border-light-outline-variant bg-light-surface-container-lowest px-gutter-sm py-gutter-xs font-mono text-mono-sm text-light-on-surface-variant">
          <span className="h-2 w-2 rounded-full bg-signal-orange" aria-hidden />
          <span className="tabular-nums">
            {active} active {active === 1 ? "rental" : "rentals"}
          </span>
        </span>
        <Button variant="outline" size="sm" pill={false} onClick={onOpenSettings}>
          <Settings size={16} aria-hidden />
          Settings
        </Button>
      </div>
    </header>
  );
}
