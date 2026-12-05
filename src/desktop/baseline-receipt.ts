import type { OperatingMode } from "../lib/types";
import type { BaselineCreationResultDto, IpcResponse, LocalUserDto } from "./contracts";
import { getEligibleTargetUsers } from "./policy-state-machine";

export interface BaselineReceipt {
  transactionId: string;
  message: string;
  registryEntryCount?: number;
}

export function getConfirmedBaselineTarget(users: LocalUserDto[] | undefined, target: { name: string; sid?: string }): LocalUserDto | undefined {
  return getEligibleTargetUsers(users).find((user) =>
    user.privilegeClassification === "StandardUser" &&
    user.name.toLowerCase() === target.name.trim().toLowerCase() &&
    (target.sid === undefined || user.sid?.toLowerCase() === target.sid.toLowerCase())
  );
}

export function readBaselineReceipt(response: IpcResponse<BaselineCreationResultDto>, mode: OperatingMode):
  | { receipt: BaselineReceipt; error?: never }
  | { receipt?: never; error: string } {
  const data = response.data;
  if (response.success !== true || data?.success !== true) {
    return { error: response.error || data?.message || "Falha ao criar a baseline." };
  }
  if (typeof data.transactionId !== "string" || !data.transactionId.trim()) {
    return { error: "O host não retornou o identificador da baseline." };
  }
  if (mode === "Real") {
    if (data.captureScope !== "UserCatalogRegistry" ||
        typeof data.timestamp !== "string" || !Number.isFinite(Date.parse(data.timestamp)) ||
        typeof data.registryEntryCount !== "number" || !Number.isSafeInteger(data.registryEntryCount) || data.registryEntryCount < 0 ||
        typeof data.message !== "string" || !data.message.trim()) {
      return { error: "O host não confirmou a gravação da baseline do catálogo do Registro." };
    }
    return { receipt: { transactionId: data.transactionId, message: "Baseline do catálogo do Registro gravada.", registryEntryCount: data.registryEntryCount } };
  }
  return { receipt: { transactionId: data.transactionId, message: data.message || "Baseline de demonstração registrada." } };
}
