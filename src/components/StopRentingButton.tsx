import { useState } from "react";
import { useRentalState } from "../state/RentalContext";
import { CircleStop } from "lucide-react";
import { Button } from "../ui/Button";
import { ConfirmDialog } from "./ConfirmDialog";

export function StopRentingButton({
  rentalId,
  label = "Stop renting",
}: {
  rentalId: string;
  label?: string;
}) {
  const { dispatch, rentalService } = useRentalState();
  const [confirming, setConfirming] = useState(false);
  const [stopping, setStopping] = useState(false);

  async function handleConfirm() {
    setConfirming(false);
    setStopping(true);
    try {
      await rentalService.stopRental(rentalId);
      // useRentalSync's polling carries the STOPPING -> RELEASED transition.
    } catch (err) {
      setStopping(false);
      dispatch({
        type: "RENTAL_ERROR",
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return (
    <>
      <Button variant="danger" disabled={stopping} onClick={() => setConfirming(true)}>
        <CircleStop size={18} aria-hidden />
        {label}
      </Button>
      {confirming && (
        <ConfirmDialog
          message="Stop renting? Your remote machine will be released."
          confirmLabel="Stop Renting"
          onConfirm={handleConfirm}
          onCancel={() => setConfirming(false)}
        />
      )}
    </>
  );
}
