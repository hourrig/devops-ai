import { useCallback, useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { CircleCheck, Copy, Wrench } from "lucide-react";
import {
  ANSIBLE_LOG_EVENT,
  appendLog,
  checkAnsible,
  installAnsible,
  needsSetup,
  type AnsibleStatus,
} from "../lib/ansibleSetup";
import { Button } from "../ui/Button";
import { Modal } from "../ui/Modal";

type Phase = "idle" | "installing" | "done";

// Offers to install Ansible when it is missing. Nothing is installed until the
// user presses "Install for me".
export function AnsibleSetupDialog() {
  const [status, setStatus] = useState<AnsibleStatus | null>(null);
  const [open, setOpen] = useState(false);
  const [phase, setPhase] = useState<Phase>("idle");
  const [log, setLog] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);

  const recheck = useCallback(async () => {
    try {
      const next = await checkAnsible();
      setStatus(next);
      if (needsSetup(next)) {
        setOpen(true);
      } else {
        setPhase("done");
      }
    } catch {
      // Not running inside Tauri (browser preview): nothing to check.
    }
  }, []);

  useEffect(() => {
    void recheck();
  }, [recheck]);

  useEffect(() => {
    const unlisten = listen<string>(ANSIBLE_LOG_EVENT, (e) => {
      setLog((lines) => appendLog(lines, e.payload));
    });
    return () => {
      void unlisten.then((fn) => fn());
    };
  }, []);

  async function install() {
    setPhase("installing");
    setError(null);
    setLog([]);
    try {
      setStatus(await installAnsible());
      setPhase("done");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setPhase("idle");
    }
  }

  if (!open || !status) return null;
  const installing = phase === "installing";
  const done = phase === "done";

  return (
    <Modal
      size="md"
      title={done ? "Ansible is ready" : "Set up Ansible"}
      subtitle={done ? (status.version ?? undefined) : "Needed to prepare the remote machine"}
      icon={done ? <CircleCheck size={20} aria-hidden /> : <Wrench size={20} aria-hidden />}
      onClose={installing ? () => {} : () => setOpen(false)}
      footer={
        done ? (
          <div className="ml-auto">
            <Button variant="primary" onClick={() => setOpen(false)}>
              Done
            </Button>
          </div>
        ) : (
          <>
            <Button variant="ghost" size="sm" disabled={installing} onClick={() => void recheck()}>
              Check again
            </Button>
            <div className="flex items-center gap-gutter-sm">
              <Button variant="outline" disabled={installing} onClick={() => setOpen(false)}>
                Later
              </Button>
              {status.installCommand && (
                <Button variant="primary" disabled={installing} onClick={() => void install()}>
                  {installing ? "Installing…" : "Install for me"}
                </Button>
              )}
            </div>
          </>
        )
      }
    >
      {!done && (
        <>
          <p className="text-body-sm">
            Remote Dev Machine uses Ansible to set up each rented machine, and it is not installed
            here yet. Renting a machine will fail until it is.
          </p>
          {status.installCommand ? (
            <p className="text-body-sm">
              “Install for me” runs <code className="font-mono">{status.installCommand}</code>.
              {status.installCommand.startsWith("pkexec") && " You will be asked for your password."}
            </p>
          ) : (
            <p className="text-body-sm">
              No supported installer was found on this machine. Install Homebrew (macOS) or pipx,
              then use “Check again”, or run one of these yourself:
            </p>
          )}
          <div className="flex items-start justify-between gap-gutter-sm rounded border border-light-outline-variant bg-light-surface-container-low p-gutter-md">
            <pre className="m-0 select-text whitespace-pre-wrap font-mono text-mono-sm">{status.manualHint}</pre>
            <Button
              variant="ghost"
              size="sm"
              aria-label="Copy install commands"
              onClick={() => void writeText(status.manualHint)}
            >
              <Copy size={14} aria-hidden />
            </Button>
          </div>
        </>
      )}

      {log.length > 0 && !done && (
        <pre
          className="m-0 max-h-48 select-text overflow-y-auto whitespace-pre-wrap rounded border border-light-outline-variant bg-light-surface-container-low p-gutter-md font-mono text-mono-sm"
          aria-label="Installer output"
        >
          {log.join("\n")}
        </pre>
      )}
      {done && (
        <p className="text-body-sm">
          Found at <code className="font-mono">{status.path}</code>. You can start renting machines.
        </p>
      )}
      {error && <p className="text-body-sm text-error">{error}</p>}
    </Modal>
  );
}
