import assert from "node:assert/strict";
import test from "node:test";
import { getConfirmedBaselineTarget, readBaselineReceipt } from "../src/desktop/baseline-receipt";
import { IPC_CONSTANTS, type IpcEnvelope, type IpcResponse, type LocalUserDto } from "../src/desktop/contracts";
import { createDesktopTransport } from "../src/desktop/ipc-bridge";
import { readRecoveryHistory, readRecoveryTransaction } from "../src/desktop/recovery-history";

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
