import { useCallback, useEffect, useState } from "react";
import {
  hfLlmChat,
  hfLlmLogs,
  hfLlmStop,
  JOB_STATE_LABELS,
  minutesLeft,
  modelKind,
  type LlmJob,
} from "../../lib/llm";
import { Button } from "../../ui/Button";
import { Card } from "../../ui/Card";
import { ConfirmDialog } from "../ConfirmDialog";
import { ConsumePanel } from "./ConsumePanel";
import { LogView } from "./LogView";
import { VideoPanel } from "./VideoPanel";

const LOG_POLL_MS = 6000;
const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

// A running Hugging Face job: status, logs, health check, how to call it, stop.
export function HfDeployment({
  job,
  accountId,
  projectId,
  model,
  refresh,
  onStopped,
}: {
  job: LlmJob;
  accountId: string;
  projectId: string;
  model: string;
  refresh: () => Promise<LlmJob | null>;
  onStopped: () => void;
}) {
  const [logs, setLogs] = useState("");
  const [health, setHealth] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmStop, setConfirmStop] = useState(false);
  const ready = job.state === "ready";
  const left = minutesLeft(job, Date.now());

  const loadLogs = useCallback(() => {
    hfLlmLogs(accountId, job.id)
      .then(setLogs)
      .catch((err) => setError(message(err)));
  }, [accountId, job.id]);

  // Logs follow along while deploying; once ready they're refreshed on request.
  useEffect(() => {
    loadLogs();
    if (ready) return;
    const timer = setInterval(loadLogs, LOG_POLL_MS);
    return () => clearInterval(timer);
  }, [loadLogs, ready]);

  async function checkStatus() {
    setHealth("Checking…");
    const next = await refresh();
    const at = new Date().toLocaleTimeString();
    setHealth(
      next?.state === "ready"
        ? `Healthy: the API answered at ${at}.`
        : `Not answering yet (${next ? JOB_STATE_LABELS[next.state] : "unknown"}) at ${at}.`,
    );
  }

  async function stop() {
    setConfirmStop(false);
    setBusy(true);
    setError(null);
    try {
      await hfLlmStop(accountId, job.id);
      onStopped();
    } catch (err) {
      setError(message(err));
      setBusy(false);
    }
  }

  return (
    <>
      <Card title="Deployment" aside={left === null ? undefined : `Stops itself in ${left} min`}>
        <p className="font-mono text-mono-md">
          {JOB_STATE_LABELS[job.state]} · {job.flavor} · {model}
        </p>
        {job.contextLength !== null && (
          <p className="text-body-sm">
            Context length: {job.contextLength.toLocaleString()} tokens
          </p>
        )}
        <div className="flex flex-wrap items-center gap-gutter-sm">
          <Button disabled={!ready} onClick={() => void checkStatus()}>
            Check status
          </Button>
          <Button onClick={loadLogs}>Refresh logs</Button>
          <Button variant="danger" disabled={busy} onClick={() => setConfirmStop(true)}>
            {busy ? "Stopping…" : "Stop renting"}
          </Button>
        </div>
        {health && <p className="text-body-sm">{health}</p>}
        {error && <p className="text-body-sm text-error">{error}</p>}
        <LogView text={logs} />
      </Card>

      {job.url && modelKind(model, null) === "video" && (
        <VideoPanel
          url={job.url}
          ready={ready}
          jobId={job.id}
          accountId={accountId}
          projectId={projectId}
        />
      )}

      {job.url && modelKind(model, null) !== "video" && (
        <ConsumePanel
          url={job.url}
          ready={ready}
          model={model}
          needsToken
          send={(prompt) => hfLlmChat(accountId, projectId, model, prompt)}
        />
      )}

      {confirmStop && (
        <ConfirmDialog
          title="Stop renting?"
          message="The GPU shuts down and the API stops answering."
          confirmLabel="Stop renting"
          onConfirm={() => void stop()}
          onCancel={() => setConfirmStop(false)}
        />
      )}
    </>
  );
}
