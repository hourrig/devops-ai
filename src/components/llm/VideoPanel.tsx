import { useEffect, useState } from "react";
import {
  hfVideoDownload,
  hfVideoStatus,
  hfVideoSubmit,
  MAX_VIDEO_SECONDS,
  promptSeconds,
  type Video,
} from "../../lib/llm";
import { Badge } from "../../ui/Badge";
import { Button } from "../../ui/Button";
import { Card } from "../../ui/Card";
import { inputClass } from "../../ui/Field";

const POLL_MS = 5000;
const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

// Making a video on a running deployment: submit a prompt, watch it, save it.
export function VideoPanel({
  url,
  ready,
  jobId,
  accountId,
  projectId,
}: {
  url: string;
  ready: boolean;
  jobId: string;
  accountId: string;
  projectId: string;
}) {
  // Remembered per job, so switching projects doesn't lose a video in progress.
  const storageKey = `hourrig_video:${jobId}`;
  const [videoId, setVideoId] = useState(() => localStorage.getItem(storageKey));
  const [video, setVideo] = useState<Video | null>(null);
  const [prompt, setPrompt] = useState("A red kite flying over a green field.");
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const seconds = promptSeconds(prompt);
  const done = video?.status === "completed";
  const working = videoId !== null && !done && video?.status !== "failed";

  useEffect(() => {
    if (!ready || !videoId || !working) return;
    const tick = () =>
      void hfVideoStatus(accountId, projectId, videoId)
        .then((next) => {
          setVideo(next);
          setError(null);
        })
        .catch((err) => setError(message(err)));
    tick();
    const timer = setInterval(tick, POLL_MS);
    return () => clearInterval(timer);
  }, [ready, videoId, working, accountId, projectId]);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(false);
    }
  }

  const submit = () =>
    run(async () => {
      setSaved(null);
      const next = await hfVideoSubmit(accountId, projectId, prompt, seconds);
      localStorage.setItem(storageKey, next.id);
      setVideo(next);
      setVideoId(next.id);
    });

  return (
    <Card
      title="Make a video"
      aside={ready ? <Badge tone="success">Ready</Badge> : <Badge tone="warning">Not ready yet</Badge>}
    >
      <p className="select-all break-all font-mono text-mono-sm">{url}/v1/videos</p>
      <label className="flex flex-col gap-gutter-xs">
        <span className="text-label-md">Prompt</span>
        <textarea
          rows={3}
          className={`${inputClass} font-sans text-body-sm`}
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
        />
      </label>
      <p className="text-body-sm text-light-on-surface-variant">
        {seconds === null
          ? `A 480p clip of about 1 second. Write a length in the prompt, such as "3 seconds", up to ${MAX_VIDEO_SECONDS}.`
          : `A 480p clip of about ${seconds} second${seconds === 1 ? "" : "s"}. Longer clips take longer to make.`}
      </p>
      <Button
        variant="primary"
        className="self-start"
        disabled={!ready || busy || working || prompt.trim() === ""}
        onClick={() => void submit()}
      >
        Generate video
      </Button>
      {videoId && (
        <p className="text-body-sm">
          {video ? video.status.replace("_", " ") : "Checking…"}
          {working && video?.progress != null && ` · ${Math.round(video.progress)}%`}
        </p>
      )}
      {done && (
        <Button
          className="self-start"
          disabled={!ready || busy}
          onClick={() =>
            void run(async () => setSaved(await hfVideoDownload(accountId, projectId, video.id)))
          }
        >
          Download
        </Button>
      )}
      {saved && <p className="break-all text-body-sm">Saved to {saved}</p>}
      {(video?.error ?? error) && (
        <p className="text-body-sm text-error">{video?.error ?? error}</p>
      )}
    </Card>
  );
}
