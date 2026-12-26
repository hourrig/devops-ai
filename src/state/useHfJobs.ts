import { useCallback, useEffect, useState } from "react";
import { hfActiveJobs, type ActiveHfJob } from "../lib/llm";

const POLL_MS = 15_000;

/** Every running Hugging Face deployment, across the saved accounts. */
export function useHfJobs() {
  const [jobs, setJobs] = useState<ActiveHfJob[]>([]);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const next = await hfActiveJobs();
      // An account that didn't answer keeps its last known jobs: a failed
      // poll doesn't mean they stopped.
      const failed = new Set(next.errors.map((e) => e.accountId));
      setJobs((last) => [...next.jobs, ...last.filter((j) => failed.has(j.accountId))]);
      setError(next.errors[0]?.message ?? null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), POLL_MS);
    return () => clearInterval(timer);
  }, [refresh]);

  return { jobs, error, refresh };
}
