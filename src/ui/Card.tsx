import type { ReactNode } from "react";
import { cx } from "./cx";

export function Card({
  title,
  aside,
  className,
  children,
}: {
  title?: string;
  aside?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section
      className={cx(
        "flex flex-col gap-gutter-sm rounded-lg border border-light-outline-variant bg-light-surface-container-lowest p-gutter-lg",
        className,
      )}
    >
      {(title || aside) && (
        <div className="flex items-center justify-between gap-gutter-md">
          {title && <h2 className="text-title-lg">{title}</h2>}
          {aside && <span className="text-label-md text-light-on-surface-variant">{aside}</span>}
        </div>
      )}
      {children}
    </section>
  );
}
