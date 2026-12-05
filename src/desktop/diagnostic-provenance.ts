import type { MachineInventoryDto, PolicyStateSummaryDto } from "./contracts";

export const DIAGNOSTIC_MAX_AGE_MS = 5 * 60 * 1000;
const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

export interface PreflightEvidence {
  computerName?: string;
  observedAt?: string;
  source?: string;
  isMock?: boolean;
}

export function diagnosticExpiry(observedAt?: string): number {
  return Date.parse(observedAt ?? "") + DIAGNOSTIC_MAX_AGE_MS;
}

function isFresh(observedAt: string | undefined, now: number): observedAt is string {
  return typeof observedAt === "string" && ISO_TIMESTAMP.test(observedAt) &&
    Date.parse(observedAt) <= now && now < diagnosticExpiry(observedAt);
}

export function isCurrentRealInventory(inventory: MachineInventoryDto | null | undefined, now = Date.now()): inventory is MachineInventoryDto {
  return inventory != null && inventory.isMock !== true && typeof inventory.computerName === "string" &&
    inventory.computerName.trim().length > 0 && isFresh(inventory.scannedAt, now) &&
    typeof inventory.windows?.buildNumber === "string" &&
    Array.isArray(inventory.localUsers) && Array.isArray(inventory.disks) &&
    Array.isArray(inventory.detectedApps) && Array.isArray(inventory.installedApps);
}

function matchesInventory(
  evidence: { computerName?: string; observedAt?: string },
  inventory: MachineInventoryDto | null | undefined,
  now: number
): boolean {
  return isCurrentRealInventory(inventory, now) &&
    typeof evidence.computerName === "string" &&
    evidence.computerName.toLowerCase() === inventory.computerName.toLowerCase() &&
    isFresh(evidence.observedAt, now) &&
    Date.parse(evidence.observedAt) >= Date.parse(inventory.scannedAt);
}

export function hasCurrentRealPreflight(
  preflight: PreflightEvidence | null | undefined,
  inventory: MachineInventoryDto | null | undefined,
  now = Date.now()
): boolean {
  return preflight?.source === "windows-inventory" && preflight.isMock === false &&
    matchesInventory(preflight, inventory, now);
}

export function hasCurrentRealPolicySummary(
  summary: PolicyStateSummaryDto | null | undefined,
  inventory: MachineInventoryDto | null | undefined,
  targetUserSid: string | null,
  now = Date.now()
): boolean {
  const observation = summary?.observation;
  if (!summary || observation?.source !== "windows-local-policy-probe" ||
    !Array.isArray(summary.items) || summary.items.length !== summary.totalPolicies) return false;
  const counts = [summary.appliedCount, summary.notConfiguredCount, summary.pendingCount];
  return counts.every((count) => Number.isSafeInteger(count) && count >= 0) &&
    counts.reduce((total, count) => total + count, 0) <= summary.totalPolicies &&
    (targetUserSid === null
      ? observation.targetUserSid === null
      : typeof observation.targetUserSid === "string" && observation.targetUserSid.toLowerCase() === targetUserSid.toLowerCase()) &&
    matchesInventory(observation, inventory, now);
}
