import { useEffect, useState, type ReactNode } from "react";
import { Circle, CircleCheck, CircleX, LoaderCircle } from "lucide-react";
import { getChecklistSteps } from "../lib/rentalChecklist";
import { onProvisioningStep } from "../lib/provisioning";
import { RentalStatus } from "../types/rental";

const STEP_STYLE: Record<string, { icon: ReactNode; text: string }> = {
  done: { icon: <CircleCheck size={18} aria-hidden />, text: "text-success" },
  current: { icon: <LoaderCircle size={18} className="animate-spin" aria-hidden />, text: "text-light-on-surface" },
  pending: { icon: <Circle size={18} aria-hidden />, text: "text-light-on-surface-variant opacity-60" },
  error: { icon: <CircleX size={18} aria-hidden />, text: "text-error" },
};

export function RentalStateChecklist({
  status,
  rentalId,
  gpu = false,
}: {
  status: RentalStatus;
  rentalId: string;
  gpu?: boolean;
}) {
  const [currentPhase, setCurrentPhase] = useState<string | null>(null);

  useEffect(() => {
    if (status !== RentalStatus.PROVISIONING) return;
    let unlisten: (() => void) | undefined;
    onProvisioningStep(rentalId, (step) => {
      if (step.state === "start") setCurrentPhase(step.phase);
    }).then((fn) => {
      unlisten = fn;
    });
    return () => unlisten?.();
  }, [rentalId, status]);

  const steps = getChecklistSteps(status, currentPhase, gpu);

  return (
    <ul className="m-0 flex list-none flex-col gap-gutter-sm p-0 text-body-md">
      {steps.map((step) => (
        <li key={step.label} className={`flex items-center gap-gutter-sm ${STEP_STYLE[step.state].text}`}>
          {STEP_STYLE[step.state].icon}
          <span>{step.label}</span>
        </li>
      ))}
    </ul>
  );
}
