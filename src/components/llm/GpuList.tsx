import { mayNotFit } from "../../lib/llm";
import { cx } from "../../ui/cx";
import { ProviderLogo, type Provider } from "../../ui/ProviderLogo";

export interface GpuRow {
  id: string;
  label: string;
  detail: string;
  /** Memory of one GPU, which is what the model has to fit in. */
  vramGb: number;
  usdPerHour: number | null;
}

export function GpuList({
  provider,
  rows,
  selected,
  modelBytes,
  onSelect,
}: {
  provider: Provider;
  rows: GpuRow[];
  selected: string | null;
  modelBytes: number | null;
  onSelect: (id: string) => void;
}) {
  return (
    <div
      role="radiogroup"
      aria-label="GPU"
      className="max-h-80 divide-y divide-light-outline-variant overflow-y-auto rounded border border-light-outline-variant"
    >
      {rows.map((row) => (
        <label
          key={row.id}
          className={cx(
            "flex cursor-pointer items-center justify-between gap-gutter-md px-gutter-md py-gutter-sm",
            row.id === selected ? "bg-light-primary-container/50" : "hover:bg-light-surface-container-low",
          )}
        >
          <span className="flex min-w-0 items-center gap-gutter-sm">
            <input
              type="radio"
              name="llm-gpu"
              className="accent-light-primary"
              checked={row.id === selected}
              onChange={() => onSelect(row.id)}
            />
            <ProviderLogo provider={provider} />
            <span className="flex flex-col">
              <span className="font-mono text-mono-md">{row.label}</span>
              <span className="text-label-sm text-light-on-surface-variant">
                {row.detail}
                {mayNotFit(modelBytes, row.vramGb) && (
                  <span className="text-error"> · model may not fit</span>
                )}
              </span>
            </span>
          </span>
          <span className="shrink-0 font-mono text-mono-sm font-medium tabular-nums">
            {row.usdPerHour === null ? "price unknown" : `$${row.usdPerHour.toFixed(2)}/hr`}
          </span>
        </label>
      ))}
    </div>
  );
}
