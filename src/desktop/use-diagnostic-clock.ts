import { useEffect, useState } from "react";
import { diagnosticExpiry } from "./diagnostic-provenance";

export function useDiagnosticClock(...timestamps: (string | undefined)[]): number {
  const [, setTick] = useState(0);
  const now = Date.now();
  const nextExpiry = Math.min(...timestamps.map(diagnosticExpiry).filter((expiry) => expiry > now));

  useEffect(() => {
    if (!Number.isFinite(nextExpiry)) return;
    const timer = window.setTimeout(() => setTick((tick) => tick + 1), Math.max(0, nextExpiry - Date.now()));
    return () => window.clearTimeout(timer);
  }, [nextExpiry]);

  return now;
}
