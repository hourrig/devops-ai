import { estimateCostUsd, formatUsd } from "../lib/cost";
import { jobUsage, type ActiveHfJob } from "../lib/llm";
import { formatElapsed } from "../lib/time";
import { useNow } from "../state/useNow";
import type { Rental } from "../types/rental";

// Time used and cost so far, ticking.
function Figures({ ms, costUsd }: { ms: number; costUsd: number | null }) {
  return (
    <span className="font-mono tabular-nums">
      {formatElapsed(ms)} · {costUsd === null ? "price unknown" : `~${formatUsd(costUsd)}`}
    </span>
  );
}

export function RentalUsage({ rental }: { rental: Rental }) {
  const now = useNow();
  if (!rental.launchedAt) return <span>Starting</span>;
  return (
    <Figures ms={now - Date.parse(rental.launchedAt)} costUsd={estimateCostUsd(rental, now)} />
  );
}

export function HfJobUsage({ active }: { active: ActiveHfJob }) {
  const now = useNow();
  if (!active.job.startedAt) return <span>Waiting for a GPU</span>;
  return <Figures {...jobUsage(active.job, active.usdPerHour, now)} />;
}
