import type { InstanceTypeOption } from "../types/rental";

// A small, ungated model that fits any supported GPU.
export const DEFAULT_MODEL = "Qwen/Qwen2.5-1.5B-Instruct";
export const DEFAULT_TIME_LIMIT_MINUTES = 120;
export const MIN_VOLUME_GB = 150;
export const MAX_VOLUME_GB = 1000;
export const DEFAULT_VOLUME_GB = 200;

export const TIME_LIMIT_CHOICES: { minutes: number; label: string }[] = [
  { minutes: 30, label: "30 minutes" },
  { minutes: 60, label: "1 hour" },
  { minutes: 120, label: "2 hours" },
  { minutes: 240, label: "4 hours" },
  { minutes: 480, label: "8 hours" },
  { minutes: 1440, label: "24 hours" },
];

export const EXTEND_CHOICES = [30, 60, 120];

// Mirrors `vllm::validate_model` on the Rust side, which is the check that
// counts; this one only keeps the Start button honest.
export function isValidModel(model: string): boolean {
  if (model.length === 0 || model.length > 96) return false;
  if ((model.match(/\//g) ?? []).length > 1 || model.includes("..")) return false;
  if (/^[.\-/]/.test(model) || /[/.]$/.test(model)) return false;
  return /^[A-Za-z0-9._\-/]+$/.test(model);
}

export function isValidHfToken(token: string): boolean {
  return token.length >= 8 && token.length <= 200 && /^[A-Za-z0-9_-]+$/.test(token);
}

export function isValidVolume(gb: number): boolean {
  return Number.isInteger(gb) && gb >= MIN_VOLUME_GB && gb <= MAX_VOLUME_GB;
}

// The all-in hourly price at a chosen disk size: the listed price assumes the
// default disk, so swap that disk's cost for the chosen one's.
export function gpuHourlyUsd(option: InstanceTypeOption, volumeGb: number): number | null {
  if (option.hourlyUsd == null || !option.gpu) return null;
  return option.hourlyUsd + (volumeGb - option.gpu.defaultVolumeGb) * option.ebsUsdPerGbHour;
}

// The most a rental can cost if it runs to its time limit.
export function maxCostUsd(hourlyUsd: number, timeLimitMinutes: number): number {
  return (hourlyUsd * timeLimitMinutes) / 60;
}

export function formatLimit(minutes: number): string {
  if (minutes < 60) return `${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m === 0 ? `${h} h` : `${h} h ${m} min`;
}

// Time left until the VM powers itself off.
export function formatRemaining(expiresAtMs: number, nowMs: number): string {
  const secs = Math.max(0, Math.floor((expiresAtMs - nowMs) / 1000));
  if (secs === 0) return "Time is up";
  const h = Math.floor(secs / 3600);
  const m = Math.floor((secs % 3600) / 60);
  if (h > 0) return `${h} h ${m.toString().padStart(2, "0")} min left`;
  if (m > 0) return `${m} min left`;
  return `${secs} s left`;
}

// True in the last 10 minutes, when the countdown should draw attention.
export function isExpiringSoon(expiresAtMs: number, nowMs: number): boolean {
  return expiresAtMs - nowMs <= 10 * 60 * 1000;
}

export function curlExample(url: string): string {
  return `curl ${url}/v1/models`;
}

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
