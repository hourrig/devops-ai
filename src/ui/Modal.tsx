import { useEffect, useRef, type ReactNode } from "react";
import { X } from "lucide-react";
import { cx } from "./cx";

// Native <dialog> gives focus trapping and Escape handling for free.
export function Modal({
  title,
  subtitle,
  icon,
  alert = false,
  size = "lg",
  onClose,
  footer,
  children,
}: {
  title: string;
  subtitle?: string;
  icon?: ReactNode;
  alert?: boolean;
  size?: "md" | "lg" | "xl";
  onClose: () => void;
  footer?: ReactNode;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  return (
    <dialog
      ref={ref}
      role={alert ? "alertdialog" : "dialog"}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === ref.current) onClose();
      }}
      className={cx(
        "m-auto w-full overflow-hidden rounded-lg border border-light-outline-variant",
        "bg-light-surface-container-lowest p-0 text-light-on-surface backdrop:bg-terminal-bg/50",
        size === "md" && "max-w-md",
        size === "lg" && "max-w-lg",
        size === "xl" && "max-w-3xl",
      )}
    >
      <header className="flex items-start justify-between gap-gutter-md border-b border-light-outline-variant px-gutter-lg py-gutter-md">
        <div className="flex items-center gap-gutter-sm">
          {icon && (
            <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-warning-container text-on-warning-container">
              {icon}
            </span>
          )}
          <div>
            <h1 className="text-title-lg">{title}</h1>
            {subtitle && (
              <p className="font-mono text-mono-sm text-light-on-surface-variant">{subtitle}</p>
            )}
          </div>
        </div>
        <button
          type="button"
          aria-label="Close dialog"
          onClick={onClose}
          className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded border border-light-outline-variant text-light-on-surface-variant hover:bg-light-surface-container"
        >
          <X size={18} aria-hidden />
        </button>
      </header>
      <div className="flex max-h-[70vh] flex-col gap-gutter-md overflow-y-auto p-gutter-lg">
        {children}
      </div>
      {footer && (
        <footer className="flex flex-wrap items-center justify-between gap-gutter-sm border-t border-light-outline-variant bg-light-surface-container-low px-gutter-lg py-gutter-md">
          {footer}
        </footer>
      )}
    </dialog>
  );
}
