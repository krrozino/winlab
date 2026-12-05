import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ReviewDrawer } from "../src/desktop/ReviewDrawer";
import { getConfirmedAdminUser, getConfirmedBaselineTarget, readBaselineReceipt } from "../src/desktop/baseline-receipt";
import { IPC_CONSTANTS, type IpcEnvelope, type IpcResponse, type LocalUserDto } from "../src/desktop/contracts";
import { createDesktopTransport } from "../src/desktop/ipc-bridge";
import { isRecoveryReviewable, readRecoveryHistory, readRecoveryTransaction, recoveryStatusLabel, recoveryStatusNotice } from "../src/desktop/recovery-history";

function response<T>(data: T): IpcResponse<T> {
  return { id: "response", replyToId: "request", success: true, data };
}

const timestamp = "2026-12-05T15:19:32Z";
const transactionId = "d9367796-cfa7-4057-806a-f18cb489b0e9";

test("REAL requires a catalog receipt and preserves native UAC cancellation for retry", () => {
  const receipt = { success: true, transactionId, timestamp, captureScope: "UserCatalogRegistry", registryEntryCount: 3, message: "Gravada" };
  const cancellation = { id: "cancel", replyToId: "request", success: false, error: "Elevação UAC cancelada pelo operador." };
  assert.deepEqual(readBaselineReceipt(cancellation, "Real"), { error: cancellation.error });
  for (const incomplete of [
    { ...receipt, captureScope: "CatalogRegistry" },
    { ...receipt, captureScope: undefined, registryBaselinePath: "X:\\fixture" },
    { ...receipt, transactionId: "" },
    { ...receipt, timestamp: "inválido" },
    { ...receipt, registryEntryCount: -1 }
  ]) assert.ok(readBaselineReceipt(response(incomplete), "Real").error);

  const retried = readBaselineReceipt(response(receipt), "Real");
  assert.equal(retried.receipt?.transactionId, transactionId);
  assert.equal(retried.receipt?.registryEntryCount, 3);
  assert.doesNotMatch(retried.receipt?.message ?? "", /AppLocker|restauração/i);
  assert.equal(readBaselineReceipt(response({ ...receipt, captureScope: undefined }), "Demo").receipt?.transactionId, transactionId);
});

test("a REAL baseline requires a local enabled standard SID and a matching username from the inventory", () => {
  const standard: LocalUserDto = {
    name: "AlunoTeste", sid: "S-1-5-21-111111111-222222222-333333333-1100",
    enabled: true, isAdmin: false, privilegeClassification: "StandardUser"
  };
  assert.equal(getConfirmedBaselineTarget([standard], { name: " alunoteste " }), standard);
  assert.equal(getConfirmedBaselineTarget([standard], { ...standard, sid: standard.sid?.replace("1100", "1101") }), undefined);
  for (const candidate of [
    { ...standard, enabled: false }, { ...standard, isAdmin: true },
    { ...standard, privilegeClassification: undefined }, { ...standard, sid: "S-1-5-32-544" }
  ]) assert.equal(getConfirmedBaselineTarget([candidate], { name: standard.name }), undefined);
});

test("recovery reads require the registry source, a real transaction ID, and a bounded, unambiguous history", () => {
  const tx = {
    transactionId, createdAt: timestamp, updatedAt: timestamp, status: "Committed",
    policyIds: ["personalization.wallpaper"], recoverySource: "WinLabRegistry"
  };
  assert.deepEqual(readRecoveryTransaction(tx), tx);
  assert.deepEqual(readRecoveryHistory(response({ recoverySource: "WinLabRegistry", transactions: [tx] })), [tx]);
  assert.equal(readRecoveryTransaction({ ...tx, transactionId: "00000000-0000-0000-0000-000000000000" }), null);
  assert.equal(readRecoveryTransaction({ ...tx, policyIds: [] }), null);
  assert.equal(readRecoveryTransaction({ ...tx, status: "Complete" }), null);
  assert.equal(readRecoveryHistory(response({ transactions: [tx] })), null);
  assert.equal(readRecoveryHistory(response({ recoverySource: "WinLabRegistry", transactions: [tx, tx] })), null);
  assert.equal(readRecoveryHistory(response({ recoverySource: "WinLabRegistry", transactions: Array(51).fill(tx) })), null);
});

test("WebView2 setup, cleanup and replay dispose the original listener and resolve its pending requests", async () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "window");
  const listeners = new Set<(event: MessageEvent) => void>();
  const sent: IpcEnvelope[] = [];
  const webview = {
    postMessage(raw: string) { sent.push(JSON.parse(raw)); },
    addEventListener(_: string, listener: (event: MessageEvent) => void) { listeners.add(listener); },
    removeEventListener(_: string, listener: (event: MessageEvent) => void) { listeners.delete(listener); }
  };
  Object.defineProperty(globalThis, "window", { configurable: true, value: { chrome: { webview } } });
  const first = createDesktopTransport();
  const nextEnvelope = (id: string, action: string): IpcEnvelope => ({ id, action, type: "query", version: "1.0.0", timestamp });
  let second: ReturnType<typeof createDesktopTransport> | undefined;
  try {
    assert.equal(listeners.size, 1);
    const pending = first.handleRequest(nextEnvelope("old", IPC_CONSTANTS.ACTION_CREATE_BASELINE));
    assert.equal(sent[0].type, "command");
    first.dispose?.();
    assert.equal(listeners.size, 0);
    assert.equal((await pending).errorCode, "IPC_BRIDGE_DISPOSED");

    second = createDesktopTransport();
    assert.equal(listeners.size, 1);
    const query = second.handleRequest(nextEnvelope("new", IPC_CONSTANTS.ACTION_QUERY_RECOVERY_HISTORY));
    assert.equal(sent[1].type, "query");
    for (const listener of listeners) listener(new MessageEvent("message", { data: { replyToId: "old", success: true } }));
    for (const listener of listeners) listener(new MessageEvent("message", { data: { replyToId: "new", success: true } }));
    assert.equal((await query).replyToId, "new");
  } finally {
    first.dispose?.();
    second?.dispose?.();
    if (descriptor) Object.defineProperty(globalThis, "window", descriptor);
    else Reflect.deleteProperty(globalThis, "window");
  }
  assert.equal(listeners.size, 0);
});

test("recovery history keeps Applying and RollingBack reviewable and labels them as interrupted or active", () => {
  const base = { transactionId, createdAt: timestamp, updatedAt: timestamp, policyIds: ["personalization.wallpaper"], recoverySource: "WinLabRegistry" };
  for (const status of ["Applying", "RollingBack"] as const) {
    const read = readRecoveryTransaction({ ...base, status });
    assert.equal(read?.status, status);
    assert.equal(isRecoveryReviewable(status), true);
    assert.match(recoveryStatusLabel(status), /interrompida ou em andamento/);
    assert.match(recoveryStatusNotice(status) ?? "", /em andamento/);
  }
  assert.equal(isRecoveryReviewable("Committed"), true);
  for (const status of ["Pending", "Verifying", "RolledBack", "Failed"] as const) assert.equal(isRecoveryReviewable(status), false);
  assert.equal(recoveryStatusNotice("Committed"), null);
  assert.equal(recoveryStatusLabel("RolledBack"), "Revertida");
});

test("manual capture admin must be an enabled local administrator in the confirmed read, never the configured name alone", () => {
  const admin: LocalUserDto = {
    name: "AdminLocal", sid: "S-1-5-21-111111111-222222222-333333333-1001",
    enabled: true, isAdmin: true, privilegeClassification: "Administrator"
  };
  assert.equal(getConfirmedAdminUser([admin], " adminlocal "), admin);
  assert.equal(getConfirmedAdminUser([admin], "Outro"), undefined);
  assert.equal(getConfirmedAdminUser(undefined, "AdminLocal"), undefined);
  assert.equal(getConfirmedAdminUser([admin], undefined), undefined);
  for (const candidate of [
    { ...admin, enabled: false }, { ...admin, isAdmin: false }, { ...admin, privilegeClassification: "Unknown" as const },
    { ...admin, privilegeClassification: undefined }, { ...admin, sid: undefined }, { ...admin, sid: "S-1-5-32-544" }
  ]) assert.equal(getConfirmedAdminUser([candidate], admin.name), undefined);
});

test("a UAC authorization that finishes near the executor limit still reaches the interface, and silence fails after the bridge timeout", async (t) => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "window");
  const listeners = new Set<(event: MessageEvent) => void>();
  const webview = {
    postMessage() {},
    addEventListener(_: string, listener: (event: MessageEvent) => void) { listeners.add(listener); },
    removeEventListener(_: string, listener: (event: MessageEvent) => void) { listeners.delete(listener); }
  };
  Object.defineProperty(globalThis, "window", { configurable: true, value: { chrome: { webview } } });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const transport = createDesktopTransport();
  const envelope = (id: string, action: string): IpcEnvelope => ({ id, action, type: "query", version: "1.0.0", timestamp });
  try {
    const late = transport.handleRequest(envelope("late", IPC_CONSTANTS.ACTION_QUERY_RECOVERY_HISTORY));
    t.mock.timers.tick(46_000);
    for (const listener of listeners) listener(new MessageEvent("message", { data: { replyToId: "late", success: true } }));
    assert.equal((await late).success, true);

    const silent = transport.handleRequest(envelope("silent", IPC_CONSTANTS.ACTION_QUERY_TRANSACTION_STATUS));
    t.mock.timers.tick(69_999);
    t.mock.timers.tick(1);
    assert.equal((await silent).errorCode, "IPC_TIMEOUT");
  } finally {
    t.mock.timers.reset();
    transport.dispose?.();
    if (descriptor) Object.defineProperty(globalThis, "window", descriptor);
    else Reflect.deleteProperty(globalThis, "window");
  }
});
test("restore preview shows the bound account, policy, transaction and executor state, and still needs explicit confirmation", () => {
  const sid = "S-1-5-21-111111111-222222222-333333333-1100";
  const preview = {
    revision: "rev", permissionId: "personalization.wallpaper", intent: "Restore", scope: "User", transactionId,
    target: { name: "AlunoTeste", sid, enabled: true, role: "Student", privilegeClassification: "StandardUser", protected: false, groupSids: [] },
    before: { origin: "WinLab", configuredState: "Blocked", effectiveState: "NotVerified", observedValue: [], evidence: null },
    after: { origin: "None", configuredState: "NotConfigured", effectiveState: "NotVerified", observedValue: [], evidence: null },
    canApply: true, limitations: []
  };
  const permission = { id: "personalization.wallpaper", name: "Papel de parede", scope: "User", compatibility: "Registro por usuário", requiresRestart: false, requiresLogoff: false, requiresAppRestart: false };
  const render = (recoveryStatus?: "Applying" | "RollingBack" | "Committed") => renderToStaticMarkup(React.createElement(ReviewDrawer, {
    open: true, mode: "Real", busy: false, items: [], selectedUser: null, validationError: null, canConfirm: false,
    adminPreview: { preview, permission, canWrite: true, recoveryStatus },
    onConfirmAdminPreview: () => {}, onRemoveItem: () => {}, onDiscardAll: () => {}, onCancel: () => {}, onConfirm: () => {}
  } as never));
  const applying = render("Applying");
  assert.match(applying, /Restauração vinculada/);
  assert.match(applying, /AlunoTeste/);
  assert.match(applying, /d9367796/);
  assert.match(applying, /Papel de parede/);
  assert.match(applying, /Aplicação interrompida ou em andamento/);
  assert.match(applying, /Confirmar e aplicar/);
  assert.match(render("RollingBack"), /Reversão interrompida ou em andamento/);
  assert.doesNotMatch(render(), /Restauração vinculada/);
});