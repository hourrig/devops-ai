import { invoke } from "@tauri-apps/api/core";
import type { ProjectDetection } from "../types/project";

export interface SyncPreview {
  changed: number;
  files: string[];
  truncated: boolean;
}

export function detectLocalProject(path: string): Promise<ProjectDetection> {
  return invoke<ProjectDetection>("detect_local_project", { path });
}

// What copying the VM's changes back into the local folder would write.
export function previewLocalSyncBack(id: string): Promise<SyncPreview> {
  return invoke<SyncPreview>("preview_local_sync_back", { id });
}

export function syncLocalProjectBack(id: string): Promise<void> {
  return invoke<void>("sync_local_project_back", { id });
}
