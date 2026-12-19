import type { ReactNode } from "react";
import { cx } from "./cx";

export type Tone = "neutral" | "success" | "warning" | "error" | "signal";

const TONES: Record<Tone, string> = {
  neutral:
    "bg-light-surface-container-lowest border border-light-outline-variant text-light-on-surface-variant",
  success: "bg-success-container text-on-success-container",
  warning: "bg-warning-container text-on-warning-container",
  error: "bg-error-container text-on-error-container",
  signal: "bg-signal-orange text-on-signal",
};

export function Badge({
  tone = "neutral",
  className,
  children,
}: {
  tone?: Tone;
  className?: string;
  children: ReactNode;
}) {
  return (
    <span
      className={cx(
        "inline-flex items-center gap-gutter-xs rounded-full px-gutter-sm py-0.5 text-label-sm",
        TONES[tone],
        className,
      )}
    >
      {children}
    </span>
  );
}
