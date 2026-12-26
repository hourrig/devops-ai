import { useCallback, useEffect, useState } from "react";
import { awsLlmChat, provisioningLog } from "../../lib/llm";
import { VLLM_STATE_LABELS, vllmLogs, vllmStatus, type VllmStatus } from "../../lib/vllm";
import { useRentalState } from "../../state/RentalContext";
import { isLive } from "../../state/rentalReducer";
import { RentalStatus, type Rental } from "../../types/rental";
import { Button } from "../../ui/Button";
import { Card } from "../../ui/Card";
import { StopRentingButton } from "../StopRentingButton";
import { ConsumePanel } from "./ConsumePanel";
import { LogView } from "./LogView";

const POLL_MS = 5000;
const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

function statusLine(rental: Rental, server: VllmStatus | null): string {
  if (rental.status === RentalStatus.FAILED) return "Failed";
  if (rental.status === RentalStatus.STOPPING) return "Stopping";
  if (!isLive(rental)) return "Setting up the GPU server";
  return server ? VLLM_STATE_LABELS[server.state] : "Connecting to the server";
}

// An AWS rental that serves a model: status, logs, health check, how to call
// it, stop.
export function AwsDeployment({ rental }: { rental: Rental }) {
  const { dispatch } = useRentalState();
  const live = isLive(rental);
  const failed = rental.status === RentalStatus.FAILED;
  const [server, setServer] = useState<VllmStatus | null>(null);
  const [logs, setLogs] = useState("");
  const [health, setHealth] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const checkServer = useCallback(async () => {
    try {
      const next = await vllmStatus(rental.id);
      setServer(next);
      return next;
    } catch (err) {
      setError(message(err));
      return null;
    }
  }, [rental.id]);

  const loadSetupLog = useCallback(() => {
    provisioningLog(rental.id)
      .then((lines) => setLogs(lines.join("\n")))
      .catch((err) => setError(message(err)));
  }, [rental.id]);

  const loadServerLog = useCallback(() => {
    vllmLogs(rental.id)
      .then(setLogs)
      .catch((err) => setError(message(err)));
  }, [rental.id]);

  const ready = server?.state === "ready";

  // Setup log until the server is up, then the server's own log while it loads
  // the model.
  useEffect(() => {
    const tick = () => {
      if (live) {
        void checkServer();
        if (!ready) loadServerLog();
      } else {
        loadSetupLog();
      }
    };
    tick();
    const timer = setInterval(tick, POLL_MS);
    return () => clearInterval(timer);
  }, [live, ready, checkServer, loadServerLog, loadSetupLog]);

  async function checkStatus() {
    setHealth("Checking…");
    const next = await checkServer();
    const at = new Date().toLocaleTimeString();
    setHealth(
      next?.state === "ready"
        ? `Healthy: the API answered at ${at}.`
        : `Not answering yet (${next ? VLLM_STATE_LABELS[next.state] : "unknown"}) at ${at}.`,
    );
  }

  const url = server?.url ?? rental.vllmUrl ?? null;
  const model = rental.gpu?.model ?? "";

  return (
    <>
      <Card title="Deployment" aside={`AWS · ${rental.machineProfile}`}>
        <p className="font-mono text-mono-md">
          {statusLine(rental, server)} · {model}
        </p>
        {server?.contextLength != null && (
          <p className="text-body-sm">
            Context length: {server.contextLength.toLocaleString()} tokens
          </p>
        )}
        {rental.error && <p className="text-body-sm text-error">{rental.error}</p>}
        <div className="flex flex-wrap items-center gap-gutter-sm">
          {failed ? (
            <Button onClick={() => dispatch({ type: "RENTAL_REMOVED", rentalId: rental.id })}>
              Back to setup
            </Button>
          ) : (
            <>
              <Button disabled={!live} onClick={() => void checkStatus()}>
                Check status
              </Button>
              {live && <Button onClick={loadServerLog}>Refresh logs</Button>}
              <StopRentingButton rentalId={rental.id} />
            </>
          )}
        </div>
        {health && <p className="text-body-sm">{health}</p>}
        {error && <p className="text-body-sm text-error">{error}</p>}
        <LogView text={logs} />
      </Card>

      {live && url && (
        <ConsumePanel
          url={url}
          ready={ready}
          model={model}
          needsToken={false}
          send={(prompt) => awsLlmChat(rental.id, prompt)}
        />
      )}
    </>
  );
}
