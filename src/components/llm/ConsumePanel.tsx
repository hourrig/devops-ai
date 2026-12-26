import { useState } from "react";
import { Copy } from "lucide-react";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { curlExample, openAiUrls, pythonExample } from "../../lib/llm";
import { Badge } from "../../ui/Badge";
import { Button } from "../../ui/Button";
import { Card } from "../../ui/Card";
import { inputClass } from "../../ui/Field";

function Copyable({ label, text }: { label: string; text: string }) {
  return (
    <div className="flex flex-col gap-gutter-xs">
      <div className="flex items-center justify-between gap-gutter-sm">
        <span className="text-label-md">{label}</span>
        <Button variant="ghost" size="sm" aria-label={`Copy ${label}`} onClick={() => void writeText(text)}>
          <Copy size={14} aria-hidden />
          Copy
        </Button>
      </div>
      <pre className="select-all overflow-x-auto whitespace-pre-wrap break-all rounded border border-light-outline-variant bg-light-surface-container-low p-gutter-sm font-mono text-mono-sm">
        {text}
      </pre>
    </div>
  );
}

// Where the model is hosted and how to call it, for OpenAI-style servers.
export function ConsumePanel({
  url,
  ready,
  model,
  needsToken,
  send,
}: {
  url: string;
  ready: boolean;
  model: string;
  needsToken: boolean;
  send: (prompt: string) => Promise<string>;
}) {
  const [prompt, setPrompt] = useState("Say hello in one sentence.");
  const [reply, setReply] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const urls = openAiUrls(url);

  async function test() {
    setSending(true);
    setError(null);
    setReply(null);
    try {
      setReply(await send(prompt));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSending(false);
    }
  }

  return (
    <Card title="API URL" aside={ready ? <Badge tone="success">Ready</Badge> : <Badge tone="warning">Not ready yet</Badge>}>
      <Copyable label="Base URL" text={urls.base} />
      <Copyable label="Chat completions URL" text={urls.chat} />
      <Copyable label="Model name" text={model} />
      <p className="text-body-sm text-light-on-surface-variant">
        {needsToken
          ? "Reachable from anywhere. Callers send a Hugging Face token."
          : "Reachable only from this computer, while this app is open."}
      </p>
      {ready && (
        <>
          <Copyable label="curl" text={curlExample(url, model, needsToken)} />
          <Copyable label="Python (pip install openai)" text={pythonExample(url, model, needsToken)} />
          <label className="flex flex-col gap-gutter-xs">
            <span className="text-label-md">Send a test prompt</span>
            <textarea
              rows={2}
              className={`${inputClass} font-sans text-body-sm`}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
            />
          </label>
          <Button
            variant="primary"
            className="self-start"
            disabled={sending || prompt.trim() === ""}
            onClick={() => void test()}
          >
            {sending ? "Waiting for the reply…" : "Send"}
          </Button>
          {reply !== null && (
            <p className="whitespace-pre-wrap rounded border border-light-outline-variant p-gutter-sm text-body-sm">
              {reply}
            </p>
          )}
          {error && <p className="text-body-sm text-error">{error}</p>}
        </>
      )}
    </Card>
  );
}
