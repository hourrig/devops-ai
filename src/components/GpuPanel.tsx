import { useCallback, useEffect, useState } from "react";
import { Copy, RefreshCw } from "lucide-react";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import {
  EXTEND_CHOICES,
  curlExample,
  formatLimit,
  formatRemaining,
  isExpiringSoon,
} from "../lib/gpu";
import {
  VLLM_STATE_LABELS,
  extendRental,
  vllmControl,
  vllmLogs,
  vllmStatus,
  type VllmAction,
  type VllmStatus,
} from "../lib/vllm";
import { useRentalState } from "../state/RentalContext";
import { useNow } from "../state/useNow";
import type { Rental } from "../types/rental";
import { Badge, type Tone } from "../ui/Badge";
import { Button } from "../ui/Button";

const STATUS_POLL_MS = 5000;

const STATE_TONE: Record<VllmStatus["state"], Tone> = {
  starting: "warning",
  ready: "success",
  stopped: "neutral",
  failed: "error",
};

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

// The vLLM side of a GPU rental: the local API URL, the server's state with
// start/stop/restart and logs, and the time limit with an extend button.
export function GpuPanel({ rental }: { rental: Rental }) {
  const { dispatch } = useRentalState();
  const gpu = rental.gpu;
  const now = useNow(1000);
  const [status, setStatus] = useState<VllmStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [logs, setLogs] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      setStatus(await vllmStatus(rental.id));
    } catch (err) {
      setError(errorText(err));
    }
  }, [rental.id]);

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), STATUS_POLL_MS);
    return () => clearInterval(timer);
  }, [refresh]);

  async function control(action: VllmAction) {
    setBusy(true);
    setError(null);
    try {
      await vllmControl(rental.id, action);
      await refresh();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  async function showLogs() {
    setError(null);
    try {
      setLogs(await vllmLogs(rental.id));
    } catch (err) {
      setError(errorText(err));
    }
  }

  async function extend(minutes: number) {
    setBusy(true);
    setError(null);
    try {
      dispatch({ type: "RENTAL_UPDATED", rental: await extendRental(rental.id, minutes) });
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  if (!gpu) return null;
  const url = status?.url ?? rental.vllmUrl ?? null;
  const expiresMs = gpu.expiresAt ? new Date(gpu.expiresAt).getTime() : null;
  const state = status?.state;

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-gutter-md overflow-y-auto rounded-lg border border-light-outline-variant bg-light-surface-container-lowest p-gutter-lg">
      <section className="flex flex-col gap-gutter-sm">
        <div className="flex flex-wrap items-center gap-gutter-sm">
          <h2 className="text-title-lg">vLLM</h2>
          {state && <Badge tone={STATE_TONE[state]}>{VLLM_STATE_LABELS[state]}</Badge>}
          <span className="font-mono text-mono-sm text-light-on-surface-variant">{gpu.model}</span>
        </div>

        {url ? (
          <div className="flex flex-col gap-gutter-xs">
            <div className="flex items-center gap-gutter-sm">
              <code className="rounded border border-light-outline-variant bg-light-surface-container-low px-gutter-sm py-gutter-xs font-mono text-mono-sm">
                {url}/v1
              </code>
              <Button
                variant="ghost"
                size="sm"
                aria-label="Copy the API URL"
                onClick={() => void writeText(`${url}/v1`)}
              >
                <Copy size={14} aria-hidden />
              </Button>
            </div>
            <p className="font-mono text-mono-sm text-light-on-surface-variant">{curlExample(url)}</p>
            <p className="text-body-sm text-light-on-surface-variant">
              This address exists only on your computer, through an encrypted SSH tunnel. It works
              while this app is open.
            </p>
          </div>
        ) : (
          <p className="text-body-sm text-light-on-surface-variant">Waiting for the SSH tunnel…</p>
        )}

        <div className="flex flex-wrap items-center gap-gutter-sm">
          <Button size="sm" disabled={busy || state === "ready"} onClick={() => void control("start")}>
            Start
          </Button>
          <Button size="sm" disabled={busy || state === "stopped"} onClick={() => void control("stop")}>
            Stop
          </Button>
          <Button size="sm" disabled={busy} onClick={() => void control("restart")}>
            Restart
          </Button>
          <Button size="sm" variant="ghost" onClick={() => void showLogs()}>
            <RefreshCw size={14} aria-hidden />
            {logs === null ? "View logs" : "Refresh logs"}
          </Button>
          {logs !== null && (
            <Button size="sm" variant="ghost" onClick={() => setLogs(null)}>
              Hide logs
            </Button>
          )}
        </div>
        {logs !== null && (
          <pre className="m-0 max-h-72 select-text overflow-auto whitespace-pre-wrap rounded border border-light-outline-variant bg-light-surface-container-low p-gutter-md font-mono text-mono-sm">
            {logs.trim() === "" ? "No log output yet." : logs}
          </pre>
        )}
        {state === "starting" && (
          <p className="text-body-sm text-light-on-surface-variant">
            The first start downloads the model weights, which can take a few minutes.
          </p>
        )}
      </section>

      <section className="flex flex-col gap-gutter-sm border-t border-light-outline-variant pt-gutter-md">
        <h2 className="text-title-lg">Time limit</h2>
        {expiresMs !== null ? (
          <p
            className={`font-mono text-mono-md tabular-nums ${
              isExpiringSoon(expiresMs, now) ? "text-error" : ""
            }`}
          >
            {formatRemaining(expiresMs, now)}
            <span className="ml-gutter-sm text-light-on-surface-variant">
              of {formatLimit(gpu.timeLimitMinutes)} · ends {new Date(expiresMs).toLocaleTimeString()}
            </span>
          </p>
        ) : (
          <p className="text-body-sm text-light-on-surface-variant">Starts when the machine launches.</p>
        )}
        <div className="flex flex-wrap items-center gap-gutter-sm">
          {EXTEND_CHOICES.map((minutes) => (
            <Button key={minutes} size="sm" disabled={busy || expiresMs === null} onClick={() => void extend(minutes)}>
              + {formatLimit(minutes)}
            </Button>
          ))}
        </div>
        <p className="text-body-sm text-light-on-surface-variant">
          The machine shuts itself down and is deleted at the limit, even if this app is closed.
          Stop renting deletes it earlier, and the model is downloaded again next time.
        </p>
      </section>

      {error && <p className="text-body-sm text-error">{error}</p>}
    </div>
  );
}
