import type { ReactNode } from "react";
import { cx } from "./cx";

export interface TabItem<T extends string> {
  id: T;
  label: string;
  badge?: ReactNode;
  disabled?: boolean;
}

// Boxed two-way switch used at the top of the sidebar.
export function SegmentedTabs<T extends string>({
  items,
  value,
  onChange,
  label,
}: {
  items: TabItem<T>[];
  value: T;
  onChange: (id: T) => void;
  label: string;
}) {
  return (
    <div
      role="tablist"
      aria-label={label}
      className="grid gap-gutter-xs rounded border border-light-outline-variant bg-light-surface-container p-gutter-xs"
      style={{ gridTemplateColumns: `repeat(${items.length}, minmax(0, 1fr))` }}
    >
      {items.map((item) => {
        const active = item.id === value;
        return (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={active}
            disabled={item.disabled}
            onClick={() => onChange(item.id)}
            className={cx(
              "flex cursor-pointer items-center justify-center gap-gutter-xs rounded-sm px-gutter-sm py-gutter-xs text-label-md transition-colors duration-100",
              active
                ? "border border-light-outline-variant bg-light-surface-container-lowest text-light-on-surface"
                : "text-light-on-surface-variant hover:text-light-on-surface",
            )}
          >
            {item.label}
            {item.badge}
          </button>
        );
      })}
    </div>
  );
}

// Underlined tab strip used inside a rental.
export function UnderlineTabs<T extends string>({
  items,
  value,
  onChange,
  label,
}: {
  items: TabItem<T>[];
  value: T;
  onChange: (id: T) => void;
  label: string;
}) {
  return (
    <div role="tablist" aria-label={label} className="flex items-center gap-gutter-lg">
      {items.map((item) => {
        const active = item.id === value;
        return (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={active}
            disabled={item.disabled}
            onClick={() => onChange(item.id)}
            className={cx(
              "cursor-pointer border-b-2 pb-gutter-sm text-label-md disabled:cursor-not-allowed disabled:opacity-50",
              active
                ? "border-light-on-surface text-light-on-surface"
                : "border-transparent text-light-on-surface-variant hover:text-light-on-surface",
            )}
          >
            {item.label}
          </button>
        );
      })}
    </div>
  );
}
