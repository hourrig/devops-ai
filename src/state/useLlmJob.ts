import { useCallback, useEffect, useState } from "react";
import { hfLlmStatus, type ApiType, type LlmJob } from "../lib/llm";

const POLL_MS = 5000;

/** Polls Hugging Face for a project's deployment. Does nothing without an account. */
export function useLlmJob(accountId: string | null, projectId: string, apiType: ApiType) {
  const [job, setJob] = useState<LlmJob | null>(null);
  const [error, setError] = useState<string | null>(null);
  // False until the first answer, so "not deployed" isn't assumed early.
  const [loaded, setLoaded] = useState(false);

  const refresh = useCallback(async (): Promise<LlmJob | null> => {
    if (!accountId) return null;
    try {
      const next = await hfLlmStatus(accountId, projectId, apiType);
      setJob(next);
      setError(null);
      setLoaded(true);
      return next;
    } catch (err) {
      // Keep the last known job: a failed poll doesn't mean it stopped.
      setError(err instanceof Error ? err.message : String(err));
      return null;
    }
  }, [accountId, projectId, apiType]);

  useEffect(() => {
    setJob(null);
    setLoaded(false);
    void refresh();
    const timer = setInterval(() => void refresh(), POLL_MS);
    return () => clearInterval(timer);
  }, [refresh]);

  return { job, setJob, loaded, error, refresh };
}
