import { useState } from "react";
import { CircleStop } from "lucide-react";
import { useRentalState } from "../state/RentalContext";
import { Button } from "../ui/Button";
import { StopRentalModal } from "./StopRentalModal";

export function StopRentingButton({
  rentalId,
  label = "Stop renting",
}: {
  rentalId: string;
  label?: string;
}) {
  const { state } = useRentalState();
  const [open, setOpen] = useState(false);
  const rental = state.rentals[rentalId];

  return (
    <>
      <Button variant="danger" onClick={() => setOpen(true)}>
        <CircleStop size={18} aria-hidden />
        {label}
      </Button>
      {open && rental && <StopRentalModal rental={rental} onClose={() => setOpen(false)} />}
    </>
  );
}
