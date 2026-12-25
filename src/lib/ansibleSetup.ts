import { invoke } from "@tauri-apps/api/core";

// Mirrors `AnsibleStatus` in src-tauri/src/ansible/setup.rs.
export interface AnsibleStatus {
  installed: boolean;
  version: string | null;
  path: string | null;
  // What "Install for me" would run; null when this machine has no installer we can drive.
  installCommand: string | null;
  manualHint: string;
}

// Tauri event carrying one line of installer output.
export const ANSIBLE_LOG_EVENT = "ansible-setup://log";

const MAX_LOG_LINES = 200;

export function checkAnsible(): Promise<AnsibleStatus> {
  return invoke<AnsibleStatus>("check_ansible");
}

export function installAnsible(): Promise<AnsibleStatus> {
  return invoke<AnsibleStatus>("install_ansible");
}

// Keep the installer output bounded so a chatty package manager can't grow it forever.
export function appendLog(lines: string[], line: string, max = MAX_LOG_LINES): string[] {
  const next = [...lines, line];
  return next.length > max ? next.slice(next.length - max) : next;
}

// The dialog only appears when Ansible is missing.
export function needsSetup(status: AnsibleStatus): boolean {
  return !status.installed;
}
