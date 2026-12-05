import type { IpcResponse, TransactionStatus } from "./contracts";

export interface RecoveryTransaction {
  transactionId: string;
  createdAt: string;
  updatedAt: string;
  status: TransactionStatus;
  policyIds: string[];
  recoverySource: "WinLabRegistry";
}

const RECOVERY_STATUSES = new Set<TransactionStatus>([
  "Pending", "Applying", "Verifying", "Committed", "RollingBack", "RolledBack", "Failed"
]);
const TRANSACTION_ID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;

export function readRecoveryTransaction(data: unknown): RecoveryTransaction | null {
  if (!data || typeof data !== "object") return null;
  const tx = data as Partial<RecoveryTransaction>;
  if (tx.recoverySource !== "WinLabRegistry" || typeof tx.transactionId !== "string" ||
      !TRANSACTION_ID.test(tx.transactionId) || !/[1-9a-f]/i.test(tx.transactionId) ||
      typeof tx.createdAt !== "string" || !Number.isFinite(Date.parse(tx.createdAt)) ||
      typeof tx.updatedAt !== "string" || !Number.isFinite(Date.parse(tx.updatedAt)) ||
      !tx.status || !RECOVERY_STATUSES.has(tx.status) ||
      !Array.isArray(tx.policyIds) || tx.policyIds.length === 0 ||
      tx.policyIds.some((id) => typeof id !== "string" || !id.trim())) return null;
  return {
    recoverySource: tx.recoverySource, transactionId: tx.transactionId, createdAt: tx.createdAt,
    updatedAt: tx.updatedAt, status: tx.status, policyIds: tx.policyIds
  };
}

export function readRecoveryHistory(response: IpcResponse): RecoveryTransaction[] | null {
  const data = response.data as { recoverySource?: unknown; transactions?: unknown } | undefined;
  if (response.success !== true || data?.recoverySource !== "WinLabRegistry" ||
      !Array.isArray(data.transactions) || data.transactions.length > 50) return null;
  const rows = data.transactions.map(readRecoveryTransaction);
  if (rows.some((row) => row === null)) return null;
  const transactions = rows as RecoveryTransaction[];
  return new Set(transactions.map((tx) => tx.transactionId.toLowerCase())).size === transactions.length ? transactions : null;
}
