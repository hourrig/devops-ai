import { useEffect, useRef, useState } from "react";
import { Button } from "../ui/Button";
import { getProvisioningLog, onProvisioningLog } from "../lib/provisioning";

// On-demand only — mounted while `open`, unmounted (and unsubscribed) when
// closed. Replays history-so-far via get_provisioning_log, then layers live
// events on top, so opening late still shows everything emitted before.
export function ProvisioningLogPanel({ rentalId, onClose }: { rentalId: string; onClose: () => void }) {
  const [lines, setLines] = useState<string[]>([]);
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancelled = false;
    let unlisten: (() => void) | undefined;

    getProvisioningLog(rentalId).then((replay) => {
      if (!cancelled) setLines(replay);
    });

    onProvisioningLog(rentalId, (line) => {
      if (!cancelled) setLines((prev) => [...prev, line]);
    }).then((fn) => {
      if (cancelled) fn();
      else unlisten = fn;
    });

    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [rentalId]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: "end" });
  }, [lines]);

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded border border-light-outline-variant bg-terminal-bg">
      <div className="flex items-center justify-between border-b border-dark-outline-variant bg-dark-surface-container-low px-gutter-md py-gutter-xs">
        <span className="font-mono text-mono-sm text-terminal-ink">Provisioning logs</span>
        <Button variant="dark" size="sm" pill={false} className="bg-dark-surface-container" onClick={onClose}>
          Close
        </Button>
      </div>
      <pre className="m-0 max-h-96 min-h-48 flex-1 overflow-auto p-gutter-md font-mono text-mono-sm text-terminal-ink">
        {lines.join("\n")}
        <div ref={bottomRef} />
      </pre>
    </div>
  );
}
