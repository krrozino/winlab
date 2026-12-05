import { IPC_CONSTANTS, IpcResponse, MachineInventoryDto, PolicyStateSummaryDto } from "./contracts";
import { OperatingMode } from "../lib/types";
import { getEligibleTargetUsers } from "./policy-state-machine";
import { hasCurrentRealPolicySummary, hasCurrentRealPreflight, isCurrentRealInventory, type PreflightEvidence } from "./diagnostic-provenance";

export interface PreflightSnapshotWithMessage extends PreflightEvidence {
  computerName: string;
  status: string;
  readinessScore: number;
  summary: { pass: number; warn: number; block: number };
  readinessMessage: string;
}

export function readPreflightSnapshot(response: IpcResponse<PreflightSnapshotWithMessage>): PreflightSnapshotWithMessage | null {
  const data = response.data;
  if (response.success !== true || !data) return null;
  const { status, readinessScore, readinessMessage, summary } = data;
  if (status !== "PASS" && status !== "WARN" && status !== "BLOCK") return null;
  if (!Number.isFinite(readinessScore) || readinessScore < 0 || readinessScore > 100) return null;
  if (typeof readinessMessage !== "string" || !summary) return null;
  const counts = [summary.pass, summary.warn, summary.block];
  return counts.every((count) => Number.isSafeInteger(count) && count >= 0) ? data : null;
}

export type ConnectionHandshakeState = "connecting" | "connected" | "failed";

export interface MachineDataSessionCallbacks {
  onModeChange(mode: OperatingMode): void;
  onConnectionState(state: ConnectionHandshakeState): void;
  onInventory(inventory: MachineInventoryDto | null): void;
  onPolicySummary(summary: PolicyStateSummaryDto | null): void;
  onPreflight(preflight: PreflightSnapshotWithMessage | null): void;
  onScanError(error: string | null): void;
  onScanning(scanning: boolean): void;
  onSelectedUserSidChange?(sid: string | null): void;
}

export type IpcSender = <T>(action: string, payload?: unknown) => Promise<IpcResponse<T>>;

const MODE_UNCONFIRMED = "O modo selecionado não está confirmado. Confirme o modo e tente novamente.";

export class MachineDataSession {
  private generation = 0;
  private machineQueryGeneration = 0;
  private policyQueryGeneration = 0;
  private disposed = false;
  private confirmedMode: OperatingMode | null = "Demo"; // Initial browser session.
  private selectedUserSid: string | null = null;
  private inventory: MachineInventoryDto | null = null;

  constructor(private readonly send: IpcSender, private readonly callbacks: MachineDataSessionCallbacks) {}

  private isCurrent(generation: number): boolean {
    return !this.disposed && generation === this.generation;
  }

  private isCurrentPolicyQuery(generation: number, policyGen: number): boolean {
    return !this.disposed && generation === this.generation && policyGen === this.policyQueryGeneration;
  }

  getSelectedUserSid(): string | null {
    return this.selectedUserSid;
  }

  dispose(): void {
    this.disposed = true;
    this.generation += 1;
    this.policyQueryGeneration += 1;
  }

  async loadInitial(): Promise<void> {
    const generation = this.generation;
    try {
      await this.queryMachineData(generation);
    } catch (err) {
      if (this.isCurrent(generation)) {
        this.callbacks.onScanError((err as Error).message);
      }
    }
  }

  async confirmMode(targetMode: OperatingMode): Promise<string | null> {
    if (this.disposed) return MODE_UNCONFIRMED;
    if (this.confirmedMode === targetMode) return null;
    return this.switchMode(targetMode);
  }

  async refresh(): Promise<void> {
    if (this.disposed || this.confirmedMode === null) return;
    const generation = this.generation;
    const queryGeneration = ++this.machineQueryGeneration;
    this.callbacks.onScanError(null);
    this.callbacks.onScanning(true);
    try {
      await this.queryMachineData(generation, queryGeneration);
    } catch (error) {
      if (this.isCurrent(generation) && queryGeneration === this.machineQueryGeneration) {
        this.invalidateInventory((error as Error).message);
      }
    } finally {
      if (this.isCurrent(generation) && queryGeneration === this.machineQueryGeneration) this.callbacks.onScanning(false);
    }
  }

  async sendInMode<T>(mode: OperatingMode, action: string, payload?: unknown): Promise<IpcResponse<T>> {
    const generation = this.generation;
    if (!this.isCurrent(generation) || this.confirmedMode !== mode) {
      throw new Error(MODE_UNCONFIRMED);
    }
    const response = await this.send<T>(action, payload);
    if (!this.isCurrent(generation) || this.confirmedMode !== mode) {
      throw new Error(MODE_UNCONFIRMED);
    }
    return response;
  }

  async switchMode(targetMode: OperatingMode): Promise<string | null> {
    if (this.disposed) return MODE_UNCONFIRMED;
    const generation = ++this.generation;
    this.confirmedMode = null;
    this.policyQueryGeneration += 1;
    const callbacks = this.callbacks;

    this.inventory = null;
    this.selectedUserSid = null;
    callbacks.onSelectedUserSidChange?.(null);
    callbacks.onInventory(null);
    callbacks.onPolicySummary(null);
    callbacks.onPreflight(null);
    callbacks.onScanError(null);
    callbacks.onModeChange(targetMode);
    callbacks.onConnectionState("connecting");
    callbacks.onScanning(true);

    try {
      const setRes = await this.send<{ mode?: string }>(IPC_CONSTANTS.ACTION_SET_MODE, { mode: targetMode });
      if (!this.isCurrent(generation)) return MODE_UNCONFIRMED;

      if (!setRes.success || typeof setRes.data?.mode !== "string" || setRes.data.mode.toLowerCase() !== targetMode.toLowerCase()) {
        const error = setRes.error || `Falha ao alternar para o modo ${targetMode === "Real" ? "Computador Real" : "Demonstração"}.`;
        callbacks.onConnectionState("failed");
        callbacks.onScanError(error);
        return error;
      }

      this.confirmedMode = targetMode;
      callbacks.onConnectionState("connected");
      await this.queryMachineData(generation);
      return this.isCurrent(generation) ? null : MODE_UNCONFIRMED;
    } catch (err) {
      if (!this.isCurrent(generation)) return MODE_UNCONFIRMED;
      const error = (err as Error).message;
      this.confirmedMode = null;
      callbacks.onConnectionState("failed");
      callbacks.onScanError(error);
      return error;
    } finally {
      if (this.isCurrent(generation)) {
        callbacks.onScanning(false);
      }
    }
  }

  private invalidateInventory(error: string): void {
    this.inventory = null;
    this.selectedUserSid = null;
    this.policyQueryGeneration += 1;
    this.callbacks.onInventory(null);
    this.callbacks.onSelectedUserSidChange?.(null);
    this.callbacks.onPolicySummary(null);
    this.callbacks.onPreflight(null);
    this.callbacks.onScanError(error);
  }

  /**
   * Consulta estados de políticas para uma conta-alvo específica com proteção contra corrida (stale responses).
   */
  async queryPoliciesForUser(
    targetUserSid: string | null,
    options?: { allowElevation?: boolean }
  ): Promise<IpcResponse<PolicyStateSummaryDto> | null> {
    if (this.disposed || this.confirmedMode === null) return null;

    const generation = this.generation;
    const policyGen = ++this.policyQueryGeneration;
    this.selectedUserSid = targetUserSid;
    this.callbacks.onSelectedUserSidChange?.(targetUserSid);
    const real = this.confirmedMode === "Real";
    if (real) this.callbacks.onPolicySummary(null);

    const payload = targetUserSid
      ? {
          targetUserSid,
          ...(options?.allowElevation ? { allowElevation: true } : {})
        }
      : options?.allowElevation
        ? { allowElevation: true }
        : undefined;

    const polRes = await this.send<PolicyStateSummaryDto>(
      IPC_CONSTANTS.ACTION_QUERY_POLICY_STATES,
      payload
    );

    if (!this.isCurrentPolicyQuery(generation, policyGen)) {
      return null;
    }

    if (polRes.success && polRes.data) {
      if (real && !hasCurrentRealPolicySummary(polRes.data, this.inventory, targetUserSid)) {
        return { ...polRes, success: false, data: undefined, error: "Consulta de políticas sem origem ou leitura atual." };
      }
      this.callbacks.onPolicySummary(polRes.data);
    }

    return polRes;
  }

  private async queryMachineData(generation: number, queryGeneration = ++this.machineQueryGeneration): Promise<void> {
    const callbacks = this.callbacks;
    const real = this.confirmedMode === "Real";
    const isCurrent = () => this.isCurrent(generation) && queryGeneration === this.machineQueryGeneration;

    const invRes = await this.send<MachineInventoryDto>(IPC_CONSTANTS.ACTION_QUERY_INVENTORY);
    if (!isCurrent()) return;
    if (real && (!invRes.success || !isCurrentRealInventory(invRes.data))) {
      this.invalidateInventory(invRes.error || "Inventário real simulado, vencido ou sem origem. Atualize a leitura.");
      return;
    }
    if (invRes.success && invRes.data) {
      this.inventory = invRes.data;
      callbacks.onInventory(invRes.data);
      const eligible = getEligibleTargetUsers(invRes.data.localUsers);
      const stillValid =
        this.selectedUserSid !== null &&
        eligible.some((u) => u.sid?.toLowerCase() === this.selectedUserSid?.toLowerCase());
      if (!stillValid) {
        this.selectedUserSid = eligible[0]?.sid ?? null;
        callbacks.onSelectedUserSidChange?.(this.selectedUserSid);
      }
    } else {
      this.invalidateInventory(invRes.error || "Falha ao consultar o inventário do computador.");
      return;
    }

    const policyGen = this.policyQueryGeneration;
    const targetUserSid = this.selectedUserSid;
    const policyPayload = targetUserSid ? { targetUserSid } : undefined;
    const polRes = await this.send<PolicyStateSummaryDto>(
      IPC_CONSTANTS.ACTION_QUERY_POLICY_STATE,
      policyPayload
    );
    if (!isCurrent()) return;
    if (this.isCurrentPolicyQuery(generation, policyGen) && polRes.success && polRes.data &&
      (!real || hasCurrentRealPolicySummary(polRes.data, this.inventory, targetUserSid))) {
      callbacks.onPolicySummary(polRes.data);
    }

    const preRes = await this.send<PreflightSnapshotWithMessage>(IPC_CONSTANTS.ACTION_QUERY_PREFLIGHT);
    if (!isCurrent()) return;
    const preflight = readPreflightSnapshot(preRes);
    callbacks.onPreflight(!real || hasCurrentRealPreflight(preflight, this.inventory) ? preflight : null);
  }
}

export function createProcessingCounter(onChange: (processing: boolean) => void): { begin(): void; end(): void } {
  let pending = 0;
  return {
    begin(): void {
      pending += 1;
      onChange(true);
    },
    end(): void {
      pending = Math.max(0, pending - 1);
      if (pending === 0) {
        onChange(false);
      }
    }
  };
}
