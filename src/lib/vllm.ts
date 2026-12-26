import { invoke } from "@tauri-apps/api/core";
import type { Rental } from "../types/rental";

// Mirrors the Rust `VllmStatus`.
export type VllmState = "starting" | "ready" | "stopped" | "failed";

export interface VllmStatus {
  state: VllmState;
  url: string | null;
  contextLength: number | null;
}

export type VllmAction = "start" | "stop" | "restart";

export const VLLM_STATE_LABELS: Record<VllmState, string> = {
  starting: "Downloading and loading the model",
  ready: "Ready",
  stopped: "Stopped",
  failed: "Failed",
};

export function vllmStatus(id: string): Promise<VllmStatus> {
  return invoke<VllmStatus>("vllm_status", { id });
}

export function vllmControl(id: string, action: VllmAction): Promise<void> {
  return invoke("vllm_control", { id, action });
}

export function vllmLogs(id: string, lines = 200): Promise<string> {
  return invoke<string>("vllm_logs", { id, lines });
}

export function extendRental(id: string, minutes: number): Promise<Rental> {
  return invoke<Rental>("extend_rental", { id, minutes });
}

export function hasSavedHfToken(): Promise<boolean> {
  return invoke<boolean>("has_saved_hf_token");
}

export function forgetHfToken(): Promise<void> {
  return invoke("forget_hf_token");
}
