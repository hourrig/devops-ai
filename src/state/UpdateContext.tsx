import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { relaunch } from "@tauri-apps/plugin-process";
import { check, type Update } from "@tauri-apps/plugin-updater";
import { downloadPercent, getSkippedVersion, shouldPrompt, skipVersion } from "../lib/updates";

export type UpdatePhase = "idle" | "checking" | "downloading" | "error";

// Result of the last check, for the Settings screen.
export type CheckResult = "none" | "up-to-date" | "available" | "error";

interface UpdateContextValue {
  currentVersion: string | null;
  phase: UpdatePhase;
  update: Update | null;
  // True while the update dialog should be on screen.
  dialogOpen: boolean;
  percent: number | null;
  lastResult: CheckResult;
  error: string | null;
  checkNow: () => Promise<void>;
  install: () => Promise<void>;
  later: () => void;
  skip: () => void;
  openDialog: () => void;
}

const UpdateContext = createContext<UpdateContextValue | null>(null);

// Wait a little after launch so the check never competes with startup work.
const LAUNCH_CHECK_DELAY_MS = 4000;

export function UpdateProvider({ children }: { children: ReactNode }) {
  const [currentVersion, setCurrentVersion] = useState<string | null>(null);
  const [phase, setPhase] = useState<UpdatePhase>("idle");
  const [update, setUpdate] = useState<Update | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [percent, setPercent] = useState<number | null>(null);
  const [lastResult, setLastResult] = useState<CheckResult>("none");
  const [error, setError] = useState<string | null>(null);
  const busy = useRef(false);

  const runCheck = useCallback(async (manual: boolean) => {
    if (busy.current) return;
    busy.current = true;
    setPhase("checking");
    setError(null);
    try {
      const found = await check();
      if (!found) {
        setUpdate(null);
        setLastResult("up-to-date");
        return;
      }
      setUpdate(found);
      setLastResult("available");
      if (shouldPrompt(found.version, getSkippedVersion(localStorage), manual)) {
        setDialogOpen(true);
      }
    } catch (err) {
      // Offline or no release published yet: silent at launch, shown on a manual check.
      setLastResult("error");
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      busy.current = false;
      setPhase("idle");
    }
  }, []);

  useEffect(() => {
    getVersion()
      .then(setCurrentVersion)
      .catch(() => {});
    if (import.meta.env.DEV) return;
    const timer = setTimeout(() => void runCheck(false), LAUNCH_CHECK_DELAY_MS);
    return () => clearTimeout(timer);
  }, [runCheck]);

  const install = useCallback(async () => {
    if (!update || busy.current) return;
    busy.current = true;
    setPhase("downloading");
    setPercent(null);
    setError(null);
    let downloaded = 0;
    let total: number | null = null;
    try {
      await update.downloadAndInstall((event) => {
        if (event.event === "Started") {
          total = event.data.contentLength ?? null;
        } else if (event.event === "Progress") {
          downloaded += event.data.chunkLength;
          setPercent(downloadPercent(downloaded, total));
        } else if (event.event === "Finished") {
          setPercent(100);
        }
      });
      await relaunch();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setPhase("idle");
    } finally {
      busy.current = false;
    }
  }, [update]);

  const value: UpdateContextValue = {
    currentVersion,
    phase,
    update,
    dialogOpen,
    percent,
    lastResult,
    error,
    checkNow: () => runCheck(true),
    install,
    later: () => setDialogOpen(false),
    skip: () => {
      if (update) skipVersion(localStorage, update.version);
      setDialogOpen(false);
    },
    openDialog: () => setDialogOpen(true),
  };

  return <UpdateContext.Provider value={value}>{children}</UpdateContext.Provider>;
}

export function useUpdater(): UpdateContextValue {
  const ctx = useContext(UpdateContext);
  if (!ctx) throw new Error("useUpdater must be used inside UpdateProvider");
  return ctx;
}
