import { useCallback, useEffect, useState } from "react";

// UI-only for now: the spend-cap killswitch setting lives in localStorage.
// Enforcement (warning at ~80%, auto-terminate at 100%) is a backend follow-up.
const KEY = "hourrig_max_cap";
const EVENT = "hourrig:max-cap";

export interface MaxCap {
  enabled: boolean;
  amountUsd: number;
}

const DEFAULT_CAP: MaxCap = { enabled: true, amountUsd: 15 };

function read(): MaxCap {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw === null) return DEFAULT_CAP;
    if (raw === "disabled") return { ...DEFAULT_CAP, enabled: false };
    const amount = Number(raw);
    return Number.isFinite(amount) && amount > 0 ? { enabled: true, amountUsd: amount } : DEFAULT_CAP;
  } catch {
    return DEFAULT_CAP;
  }
}

export function useMaxCap(): [MaxCap, (cap: MaxCap) => void] {
  const [cap, setCapState] = useState<MaxCap>(read);

  useEffect(() => {
    const sync = () => setCapState(read());
    window.addEventListener(EVENT, sync);
    return () => window.removeEventListener(EVENT, sync);
  }, []);

  const setCap = useCallback((next: MaxCap) => {
    try {
      localStorage.setItem(KEY, next.enabled ? String(next.amountUsd) : "disabled");
    } catch {
      /* storage unavailable: keep in-memory only */
    }
    setCapState(next);
    window.dispatchEvent(new Event(EVENT));
  }, []);

  return [cap, setCap];
}
