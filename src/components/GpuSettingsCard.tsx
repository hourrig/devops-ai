import { useEffect, useState } from "react";
import { TriangleAlert } from "lucide-react";
import {
  DEFAULT_MODEL,
  DEFAULT_TIME_LIMIT_MINUTES,
  DEFAULT_VOLUME_GB,
  MAX_VOLUME_GB,
  MIN_VOLUME_GB,
  TIME_LIMIT_CHOICES,
  formatLimit,
  gpuHourlyUsd,
  isValidHfToken,
  isValidModel,
  isValidVolume,
  maxCostUsd,
} from "../lib/gpu";
import { hasSavedHfToken } from "../lib/vllm";
import type { GpuRentalRequest, InstanceTypeOption } from "../types/rental";
import { Card } from "../ui/Card";

export interface GpuSettings {
  model: string;
  timeLimitMinutes: number;
  volumeGb: number;
  hfToken: string;
  rememberToken: boolean;
  useSavedToken: boolean;
}

export const INITIAL_GPU_SETTINGS: GpuSettings = {
  model: DEFAULT_MODEL,
  timeLimitMinutes: DEFAULT_TIME_LIMIT_MINUTES,
  volumeGb: DEFAULT_VOLUME_GB,
  hfToken: "",
  rememberToken: false,
  useSavedToken: false,
};

export function gpuSettingsValid(settings: GpuSettings): boolean {
  return (
    isValidModel(settings.model.trim()) &&
    isValidVolume(settings.volumeGb) &&
    (settings.hfToken === "" || isValidHfToken(settings.hfToken))
  );
}

export function toGpuRequest(settings: GpuSettings): GpuRentalRequest {
  const token = settings.hfToken.trim();
  return {
    model: settings.model.trim(),
    timeLimitMinutes: settings.timeLimitMinutes,
    volumeGb: settings.volumeGb,
    hfToken: token || undefined,
    useSavedToken: token === "" && settings.useSavedToken,
    rememberToken: token !== "" && settings.rememberToken,
  };
}

// Extra settings for a GPU machine: the model vLLM serves, a time limit that
// the VM itself enforces, and the disk size.
export function GpuSettingsCard({
  option,
  settings,
  onChange,
}: {
  option: InstanceTypeOption;
  settings: GpuSettings;
  onChange: (next: GpuSettings) => void;
}) {
  const [savedToken, setSavedToken] = useState(false);
  useEffect(() => {
    hasSavedHfToken()
      .then(setSavedToken)
      .catch(() => setSavedToken(false));
  }, []);

  const set = (patch: Partial<GpuSettings>) => onChange({ ...settings, ...patch });
  const hourly = gpuHourlyUsd(option, settings.volumeGb);
  const modelOk = isValidModel(settings.model.trim());
  const tokenOk = settings.hfToken === "" || isValidHfToken(settings.hfToken);
  const volumeOk = isValidVolume(settings.volumeGb);
  const field =
    "rounded border border-light-outline-variant bg-light-surface-container-low px-gutter-sm py-gutter-xs text-body-sm focus:border-light-on-surface focus:outline-none";

  return (
    <Card title="GPU & vLLM" aside={option.gpu ? `${option.gpu.name} · ${option.instanceType}` : undefined}>
      <div className="flex flex-col gap-gutter-md">
        <label className="flex flex-col gap-gutter-xs">
          <span className="text-label-md">Model</span>
          <input
            className={`${field} font-mono`}
            value={settings.model}
            spellCheck={false}
            onChange={(e) => set({ model: e.target.value })}
            aria-invalid={!modelOk}
          />
          <span className="text-label-sm text-light-on-surface-variant">
            A Hugging Face model id. It is downloaded when the machine starts and served on
            http://localhost:8000 on your computer.
          </span>
          {!modelOk && (
            <span className="text-label-sm text-error">
              Use letters, digits, ".", "-", "_" and at most one "/", like org/model-name.
            </span>
          )}
        </label>

        <div className="flex flex-col gap-gutter-xs">
          <span className="text-label-md">Hugging Face token (only for gated models)</span>
          <input
            type="password"
            aria-label="Hugging Face token"
            autoComplete="off"
            className={`${field} font-mono`}
            value={settings.hfToken}
            placeholder={settings.useSavedToken ? "Using your saved token" : "hf_…"}
            disabled={settings.useSavedToken}
            onChange={(e) => set({ hfToken: e.target.value })}
            aria-invalid={!tokenOk}
          />
          {!tokenOk && <span className="text-label-sm text-error">That doesn't look like a token.</span>}
          <span className="flex flex-wrap items-center gap-gutter-md text-label-sm text-light-on-surface-variant">
            <label className="inline-flex items-center gap-gutter-xs">
              <input
                type="checkbox"
                className="accent-light-primary"
                checked={settings.rememberToken}
                disabled={settings.hfToken === "" || settings.useSavedToken}
                onChange={(e) => set({ rememberToken: e.target.checked })}
              />
              Save in the OS keychain
            </label>
            {savedToken && (
              <label className="inline-flex items-center gap-gutter-xs">
                <input
                  type="checkbox"
                  className="accent-light-primary"
                  checked={settings.useSavedToken}
                  onChange={(e) => set({ useSavedToken: e.target.checked, hfToken: "" })}
                />
                Use my saved token
              </label>
            )}
          </span>
        </div>

        <div className="flex flex-wrap gap-gutter-lg">
          <label className="flex flex-col gap-gutter-xs">
            <span className="text-label-md">Time limit</span>
            <select
              className={field}
              value={settings.timeLimitMinutes}
              onChange={(e) => set({ timeLimitMinutes: Number(e.target.value) })}
            >
              {TIME_LIMIT_CHOICES.map((c) => (
                <option key={c.minutes} value={c.minutes}>
                  {c.label}
                </option>
              ))}
            </select>
            <span className="max-w-64 text-label-sm text-light-on-surface-variant">
              The machine shuts itself down and is deleted at the limit, even if the app is
              closed. You can extend it while it runs.
            </span>
          </label>

          <label className="flex flex-col gap-gutter-xs">
            <span className="text-label-md">Disk (GB)</span>
            <input
              type="number"
              className={`${field} w-28 font-mono tabular-nums`}
              min={MIN_VOLUME_GB}
              max={MAX_VOLUME_GB}
              step={50}
              value={settings.volumeGb}
              onChange={(e) => set({ volumeGb: Number(e.target.value) })}
              aria-invalid={!volumeOk}
            />
            <span className="max-w-64 text-label-sm text-light-on-surface-variant">
              Holds the image, vLLM and the model weights. {MIN_VOLUME_GB}–{MAX_VOLUME_GB} GB.
            </span>
          </label>
        </div>

        <p className="font-mono text-mono-sm tabular-nums">
          {hourly == null
            ? "Price unknown"
            : `$${hourly.toFixed(3)}/hr · at most $${maxCostUsd(hourly, settings.timeLimitMinutes).toFixed(2)} over ${formatLimit(settings.timeLimitMinutes)}`}
        </p>

        <ul className="m-0 flex list-none flex-col gap-gutter-xs p-0 text-body-sm text-light-on-surface-variant">
          <li>The GPU speeds up vLLM only. The remote desktop is drawn by the CPU.</li>
          <li>Stop renting deletes the machine and its disk, so the model is downloaded again next time.</li>
        </ul>
        <div className="flex gap-gutter-sm rounded border border-warning/30 bg-warning-container p-gutter-md text-on-warning-container">
          <TriangleAlert size={18} className="mt-0.5 shrink-0" aria-hidden />
          <p className="text-body-sm">
            New AWS accounts have a quota of 0 vCPUs for GPU (G and VT) instances, so the first
            start can fail until you request an increase in Service Quotas. The app checks this
            before launching anything and tells you if that is the case.
          </p>
        </div>
      </div>
    </Card>
  );
}
