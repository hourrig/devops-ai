import { useEffect, useRef } from "react";

export function LogView({ text }: { text: string }) {
  const box = useRef<HTMLPreElement>(null);
  // Follow the newest line.
  useEffect(() => {
    if (box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [text]);

  return (
    <pre
      ref={box}
      aria-label="Deployment logs"
      className="max-h-64 overflow-auto rounded bg-terminal-bg p-gutter-sm font-mono text-label-sm text-terminal-ink"
    >
      {text || "No log lines yet."}
    </pre>
  );
}
