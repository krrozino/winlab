import test from "node:test";
import assert from "node:assert/strict";
import React from "react";
import ReactDOMServer from "react-dom/server";

import { IPC_CONSTANTS, IpcEnvelope, IpcResponse, MachineInventoryDto, PolicyStateSummaryDto } from "../src/desktop/contracts";
import { ConnectionHandshakeState, MachineDataSession, PreflightSnapshotWithMessage, createProcessingCounter } from "../src/desktop/machine-data-session";
import { MockDesktopAgent } from "../src/desktop/mock-agent";
import { DemoBanner } from "../src/desktop/DemoBanner";
import { OperatingMode } from "../src/lib/types";

const ISO = new Date().toISOString();

function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

interface PendingRequest {
  action: string;
  resolve: (response: IpcResponse<never>) => void;
}

class DeferredTransport {
  public sent: string[] = [];
  private pending: PendingRequest[] = [];

  async handleRequest<T>(envelope: IpcEnvelope): Promise<IpcResponse<T>> {
    this.sent.push(envelope.action);
    return new Promise<IpcResponse<T>>((resolve) => {
      this.pending.push({
        action: envelope.action,
        resolve: resolve as unknown as (response: IpcResponse<never>) => void
      });
    });
  }

  respond(action: string, response: { success: boolean; data?: unknown; error?: string }): void {
    const index = this.pending.findIndex((request) => request.action === action);
    assert.ok(index >= 0, `no pending request for action '${action}' (sent: ${this.sent.join(", ")})`);
    const [request] = this.pending.splice(index, 1);
    request.resolve({
      id: `res-${Math.random().toString(36).slice(2)}`,
      replyToId: "req",
      ...response
    } as IpcResponse<never>);
  }

  pendingActions(): string[] {
    return this.pending.map((request) => request.action);
  }
}

function mockInventory(isMock: boolean): MachineInventoryDto {
  return {
    computerName: isMock ? "LAB-MICROLINS-01" : "REAL-PC",
    scannedAt: ISO,
    ...(isMock ? { isMock: true } : {}),
    windows: { caption: "Windows 11 Pro", version: "10.0.26100", buildNumber: "26100", architecture: "64-bit", ubr: 1742 },
    detectedApps: [],
    installedApps: [],
    localUsers: [{ name: "user", enabled: true, isAdmin: false, sid: "S-1-5-21-1-1001" }],
    disks: [{ device: "C:", totalGb: 100, freeGb: 50, freePercent: 50 }]
  };
}

const policySummary: PolicyStateSummaryDto = {
  totalPolicies: 0, appliedCount: 0, notConfiguredCount: 0, pendingCount: 0, items: [],
  observation: {
    computerName: "REAL-PC", targetUserSid: "S-1-5-21-1-1001",
    observedAt: ISO, source: "windows-local-policy-probe"
  }
};
const preflight: PreflightSnapshotWithMessage = {
  computerName: "REAL-PC",
  isMock: false,
  source: "windows-inventory",
  observedAt: ISO,
  status: "PASS",
  readinessScore: 92,
  summary: { pass: 8, warn: 2, block: 0 },
  readinessMessage: "ok"
};

type Sender = <T>(action: string, payload?: unknown) => Promise<IpcResponse<T>>;

function createHarness(sender?: Sender) {
  const state = {
    mode: "Demo" as OperatingMode,
    connectionState: "connected" as ConnectionHandshakeState,
    connectionHistory: [] as ConnectionHandshakeState[],
    inventory: null as MachineInventoryDto | null,
    policySummary: null as PolicyStateSummaryDto | null,
    preflight: null as PreflightSnapshotWithMessage | null,
    selectedUserSid: null as string | null,
    scanError: null as string | null,
    isScanning: false
  };
  const transport = new DeferredTransport();
  const send: Sender =
    sender ??
    (<T>(action: string, payload?: unknown) =>
      transport.handleRequest<T>({
        id: "req",
        version: IPC_CONSTANTS.PROTOCOL_VERSION,
        timestamp: ISO,
        type: "query",
        action,
        payload
      }));

  const session = new MachineDataSession(send, {
    onModeChange: (mode) => {
      state.mode = mode;
    },
    onConnectionState: (connection) => {
      state.connectionState = connection;
      state.connectionHistory.push(connection);
    },
    onInventory: (inventory) => {
      state.inventory = inventory;
    },
    onPolicySummary: (summary) => {
      state.policySummary = summary;
    },
    onPreflight: (snapshot) => {
      state.preflight = snapshot;
    },
    onScanError: (error) => {
      state.scanError = error;
    },
    onSelectedUserSidChange: (sid) => {
      state.selectedUserSid = sid;
    },
    onScanning: (scanning) => {
      state.isScanning = scanning;
    }
  });

  return { state, transport, session };
}

test("REAL session rejects mock or expired inventory before publishing any machine data", async () => {
  for (const inventory of [mockInventory(true), { ...mockInventory(false), scannedAt: "2020-01-01T00:00:00Z" }]) {
    const { state, transport, session } = createHarness();
    const opening = session.switchMode("Real");
    transport.respond(IPC_CONSTANTS.ACTION_SET_MODE, { success: true, data: { mode: "Real" } });
    await flush();
    transport.respond(IPC_CONSTANTS.ACTION_QUERY_INVENTORY, { success: true, data: inventory });
    await opening;
    assert.equal(state.inventory, null);
    assert.equal(state.preflight, null);
    assert.equal(state.policySummary, null);
    assert.match(state.scanError ?? "", /simulado, vencido ou sem origem/);
    assert.deepEqual(transport.sent, [IPC_CONSTANTS.ACTION_SET_MODE, IPC_CONSTANTS.ACTION_QUERY_INVENTORY]);
  }
});

test("DEMO → REAL → DEMO clears the selected SID before each acknowledgment and discards delayed network data", async () => {
  const { state, transport, session } = createHarness();
  const realSid = "S-1-5-21-2-1101";
  const demoSid = "S-1-5-21-1-1001";
  const networkAction = IPC_CONSTANTS.ACTION_QUERY_NETWORK_SHARES;

  async function load(mode: OperatingMode, opening: Promise<unknown>) {
    const inventory = mockInventory(mode === "Demo");
    inventory.localUsers[0].sid = mode === "Real" ? realSid : demoSid;
    transport.respond(IPC_CONSTANTS.ACTION_QUERY_INVENTORY, { success: true, data: inventory });
    await flush();
    transport.respond(IPC_CONSTANTS.ACTION_QUERY_POLICY_STATE, { success: false });
    await flush();
    transport.respond(IPC_CONSTANTS.ACTION_QUERY_PREFLIGHT, { success: false });
    await opening;
  }

  await load("Demo", session.loadInitial());
  assert.equal(state.selectedUserSid, demoSid);
  const oldNetwork = session.sendInMode("Demo", networkAction);
  const discarded = assert.rejects(oldNetwork, /modo selecionado não está confirmado/);

  const real = session.switchMode("Real");
  assert.equal(state.selectedUserSid, null);
  assert.equal(session.getSelectedUserSid(), null);
  transport.respond(IPC_CONSTANTS.ACTION_SET_MODE, { success: true, data: { mode: "Real" } });
  await flush();
  await load("Real", real);
  assert.equal(state.selectedUserSid, realSid);

  const demo = session.switchMode("Demo");
  assert.equal(state.selectedUserSid, null);
  transport.respond(IPC_CONSTANTS.ACTION_SET_MODE, { success: true, data: { mode: "Demo" } });
  await flush();
  await load("Demo", demo);
  transport.respond(networkAction, { success: true, data: { isMock: true } });
  await discarded;
  assert.equal(state.selectedUserSid, demoSid);
});

test("refresh within one mode keeps its confirmed SID until the inventory replaces it or fails", async () => {
  const { state, transport, session } = createHarness();
  const opening = session.loadInitial();
  transport.respond(IPC_CONSTANTS.ACTION_QUERY_INVENTORY, { success: true, data: mockInventory(true) });
  await flush();
  transport.respond(IPC_CONSTANTS.ACTION_QUERY_POLICY_STATE, { success: false });
  await flush();
  transport.respond(IPC_CONSTANTS.ACTION_QUERY_PREFLIGHT, { success: false });
  await opening;

  const refreshing = session.refresh();
  assert.equal(state.selectedUserSid, "S-1-5-21-1-1001");
  transport.respond(IPC_CONSTANTS.ACTION_QUERY_INVENTORY, { success: false, error: "Inventário indisponível" });
  await refreshing;
  assert.equal(state.inventory, null);
  assert.equal(state.selectedUserSid, null);
  assert.equal(state.scanError, "Inventário indisponível");
  assert.equal(transport.sent.includes(IPC_CONSTANTS.ACTION_SET_MODE), false);
});

test("changing the REAL account hides the old policy summary and rejects a response for that account", async () => {
  const { state, transport, session } = createHarness();
  const opening = session.switchMode("Real");
  transport.respond(IPC_CONSTANTS.ACTION_SET_MODE, { success: true, data: { mode: "Real" } });
  await flush();
  transport.respond(IPC_CONSTANTS.ACTION_QUERY_INVENTORY, { success: true, data: mockInventory(false) });
  await flush();
  transport.respond(IPC_CONSTANTS.ACTION_QUERY_POLICY_STATE, { success: true, data: policySummary });
  await flush();
  transport.respond(IPC_CONSTANTS.ACTION_QUERY_PREFLIGHT, { success: true, data: preflight });
  await opening;
  assert.equal(state.policySummary, policySummary);

  const selecting = session.queryPoliciesForUser("S-1-5-21-1-1002");
  assert.equal(state.policySummary, null);
  transport.respond(IPC_CONSTANTS.ACTION_QUERY_POLICY_STATES, { success: true, data: policySummary });
  assert.equal((await selecting)?.success, false);
  assert.equal(state.policySummary, null);
  assert.equal(state.preflight, preflight, "machine-scoped preflight is independent of the selected policy target");
});

test("stale initial load never repopulates state after a mode switch", async () => {
  const { state, transport, session } = createHarness();
  const initial = session.loadInitial();
  const switching = session.switchMode("Real");

  assert.equal(state.mode, "Real");
  assert.equal(state.inventory === null, true);
  assert.equal(state.isScanning, true);

  transport.respond(IPC_CONSTANTS.ACTION_QUERY_INVENTORY, { success: true, data: mockInventory(true) });
  await initial;
  assert.equal(state.inventory === null, true, "late Demo inventory from the initial load must be dropped");

  transport.respond(IPC_CONSTANTS.ACTION_SET_MODE, { success: true, data: { mode: "Real" } });
  await flush();
  transport.respond(IPC_CONSTANTS.ACTION_QUERY_INVENTORY, { success: true, data: mockInventory(false) });
  await flush();
  transport.respond(IPC_CONSTANTS.ACTION_QUERY_POLICY_STATE, { success: true, data: policySummary });
  await flush();
  transport.respond(IPC_CONSTANTS.ACTION_QUERY_PREFLIGHT, { success: true, data: preflight });
  await switching;

  assert.equal(state.mode, "Real");
  assert.equal(state.inventory?.computerName, "REAL-PC");
  assert.equal(state.inventory?.isMock, undefined);
  assert.equal(state.isScanning, false);
  assert.equal(state.scanError, null);
});

test("rapid DEMO to REAL to DEMO toggles keep only the last generation", async () => {
  const { state, transport, session } = createHarness();
  const initial = session.loadInitial();
  transport.respond(IPC_CONSTANTS.ACTION_QUERY_INVENTORY, { success: true, data: mockInventory(true) });
  await flush();
  transport.respond(IPC_CONSTANTS.ACTION_QUERY_POLICY_STATE, { success: true, data: policySummary });
  await flush();
  transport.respond(IPC_CONSTANTS.ACTION_QUERY_PREFLIGHT, { success: true, data: preflight });
  await initial;
  assert.equal(state.inventory?.isMock, true);

  const toReal = session.switchMode("Real");
  const toDemo = session.switchMode("Demo");

  assert.equal(state.mode, "Demo");
  assert.equal(state.inventory === null, true, "second toggle purges state synchronously");
  assert.equal(state.isScanning, true);

  transport.respond(IPC_CONSTANTS.ACTION_SET_MODE, { success: true, data: { mode: "Real" } });
  await toReal;
  assert.equal(state.inventory === null, true, "stale REAL generation must not apply data in Demo mode");

  transport.respond(IPC_CONSTANTS.ACTION_SET_MODE, { success: true, data: { mode: "Demo" } });
  await flush();
  transport.respond(IPC_CONSTANTS.ACTION_QUERY_INVENTORY, { success: true, data: mockInventory(true) });
  await flush();
  transport.respond(IPC_CONSTANTS.ACTION_QUERY_POLICY_STATE, { success: true, data: policySummary });
  await flush();
  transport.respond(IPC_CONSTANTS.ACTION_QUERY_PREFLIGHT, { success: true, data: preflight });
  await toDemo;

  assert.equal(state.mode, "Demo");
  assert.equal(state.inventory?.isMock, true);
  assert.equal(state.policySummary, policySummary);
  assert.equal(state.preflight, preflight);
  assert.equal(state.isScanning, false);
  assert.equal(state.scanError, null);
});

test("responses resolved after a newer toggle started are dropped mid-generation", async () => {
  const { state, transport, session } = createHarness();
  const toReal = session.switchMode("Real");

  transport.respond(IPC_CONSTANTS.ACTION_SET_MODE, { success: true, data: { mode: "Real" } });
  await flush();
  transport.respond(IPC_CONSTANTS.ACTION_QUERY_INVENTORY, { success: true, data: mockInventory(false) });
  await flush();
  assert.equal(state.inventory?.computerName, "REAL-PC");

  const toDemo = session.switchMode("Demo");
  transport.respond(IPC_CONSTANTS.ACTION_QUERY_POLICY_STATE, { success: true, data: policySummary });
  await toReal;
  assert.equal(state.policySummary === null, true, "stale REAL policies must not land after the switch to Demo");
  assert.equal(state.inventory === null, true, "purge from the newer toggle is preserved");

  transport.respond(IPC_CONSTANTS.ACTION_SET_MODE, { success: true, data: { mode: "Demo" } });
  await flush();
  transport.respond(IPC_CONSTANTS.ACTION_QUERY_INVENTORY, { success: true, data: mockInventory(true) });
  await flush();
  transport.respond(IPC_CONSTANTS.ACTION_QUERY_POLICY_STATE, { success: true, data: policySummary });
  await flush();
  transport.respond(IPC_CONSTANTS.ACTION_QUERY_PREFLIGHT, { success: true, data: preflight });
  await toDemo;

  assert.equal(state.mode, "Demo");
  assert.equal(state.inventory?.isMock, true);
  assert.equal(state.isScanning, false);
});

test("late preflight from the initial DEMO cannot repopulate state after a rapid toggle fails", async () => {
  const { state, transport, session } = createHarness();
  const initial = session.loadInitial();
  transport.respond(IPC_CONSTANTS.ACTION_QUERY_INVENTORY, { success: true, data: mockInventory(true) });
  await flush();
  transport.respond(IPC_CONSTANTS.ACTION_QUERY_POLICY_STATE, { success: true, data: policySummary });
  await flush();

  const toReal = session.switchMode("Real");
  const toDemo = session.switchMode("Demo");
  const toRealAgain = session.switchMode("Real");
  transport.respond(IPC_CONSTANTS.ACTION_SET_MODE, { success: true, data: { mode: "Real" } });
  transport.respond(IPC_CONSTANTS.ACTION_SET_MODE, { success: true, data: { mode: "Demo" } });
  transport.respond(IPC_CONSTANTS.ACTION_SET_MODE, { success: false, error: "Tempo limite simulado." });
  await Promise.all([toReal, toDemo, toRealAgain]);

  transport.respond(IPC_CONSTANTS.ACTION_QUERY_PREFLIGHT, { success: true, data: preflight });
  await initial;
  assert.equal(state.connectionState, "failed");
  assert.equal(state.scanError, "Tempo limite simulado.");
  assert.equal(state.inventory, null);
  assert.equal(state.policySummary, null);
  assert.equal(state.preflight, null);
  assert.equal(state.isScanning, false);
  assert.deepEqual(transport.pendingActions(), []);
});

test("unavailable or partial REAL preflight cannot be replaced by a stale DEMO result", async () => {
  const responses = [
    { success: false, error: "Diagnóstico pré-voo indisponível.", data: preflight },
    { success: true, data: { status: "PASS", readinessScore: 100 } }
  ];
  for (const response of responses) {
    const { state, transport, session } = createHarness();
    const initial = session.loadInitial();
    transport.respond(IPC_CONSTANTS.ACTION_QUERY_INVENTORY, { success: true, data: mockInventory(true) });
    await flush();
    transport.respond(IPC_CONSTANTS.ACTION_QUERY_POLICY_STATE, { success: true, data: policySummary });
    await flush();

    const switching = session.switchMode("Real");
    transport.respond(IPC_CONSTANTS.ACTION_SET_MODE, { success: true, data: { mode: "Real" } });
    await flush();
    transport.respond(IPC_CONSTANTS.ACTION_QUERY_INVENTORY, { success: true, data: mockInventory(false) });
    await flush();
    transport.respond(IPC_CONSTANTS.ACTION_QUERY_POLICY_STATE, { success: true, data: policySummary });
    await flush();
    transport.respond(IPC_CONSTANTS.ACTION_QUERY_PREFLIGHT, { success: true, data: preflight });
    await initial;
    assert.equal(state.preflight, null);

    transport.respond(IPC_CONSTANTS.ACTION_QUERY_PREFLIGHT, response);
    await switching;
    assert.equal(state.preflight, null);
    assert.equal(state.inventory?.isMock, undefined);
    assert.equal(state.connectionState, "connected");
  }
});

test("mode.set failure is fail-closed: error state, no machine queries, no fake success", async () => {
  const { state, transport, session } = createHarness();
  const switching = session.switchMode("Real");

  transport.respond(IPC_CONSTANTS.ACTION_SET_MODE, { success: false, error: "Host rejeitou a alternância de modo." });
  await switching;

  assert.equal(state.scanError, "Host rejeitou a alternância de modo.");
  assert.deepEqual(transport.sent, [IPC_CONSTANTS.ACTION_SET_MODE], "no machine query may precede a validated mode.set");
  assert.deepEqual(transport.pendingActions(), []);
  assert.equal(state.inventory, null);
  assert.equal(state.policySummary, null);
  assert.equal(state.preflight, null);
  assert.equal(state.isScanning, false);
});

test("user policy queries wait for mode confirmation and stay blocked on mode.set failure", async () => {
  const { state, transport, session } = createHarness();
  const previousSid = "S-1-5-21-1-1001";
  const nextSid = "S-1-5-21-1-1002";
  const staleQuery = session.queryPoliciesForUser(previousSid);

  const toReal = session.switchMode("Real");
  const toDemo = session.switchMode("Demo");
  const duringSwitch = session.queryPoliciesForUser(nextSid);
  assert.deepEqual(transport.sent, [
    IPC_CONSTANTS.ACTION_QUERY_POLICY_STATES,
    IPC_CONSTANTS.ACTION_SET_MODE,
    IPC_CONSTANTS.ACTION_SET_MODE
  ]);
  assert.equal(await duringSwitch, null);

  transport.respond(IPC_CONSTANTS.ACTION_SET_MODE, { success: true, data: { mode: "Real" } });
  await toReal;
  assert.equal(state.connectionState, "connecting");
  transport.respond(IPC_CONSTANTS.ACTION_SET_MODE, { success: false, error: "Falha simulada de modo." });
  await toDemo;
  transport.respond(IPC_CONSTANTS.ACTION_QUERY_POLICY_STATES, { success: true, data: policySummary });
  assert.equal(await staleQuery, null);
  assert.equal(state.connectionState, "failed");
  assert.equal(state.scanError, "Falha simulada de modo.");
  assert.equal(state.policySummary, null);
  assert.equal(await session.queryPoliciesForUser(nextSid), null);
  assert.deepEqual(transport.pendingActions(), []);

  const retry = session.switchMode("Demo");
  transport.respond(IPC_CONSTANTS.ACTION_SET_MODE, { success: true, data: { mode: "Demo" } });
  await flush();
  const currentQuery = session.queryPoliciesForUser(nextSid);
  transport.respond(IPC_CONSTANTS.ACTION_QUERY_POLICY_STATES, { success: true, data: policySummary });
  assert.equal((await currentQuery)?.data, policySummary);

  transport.respond(IPC_CONSTANTS.ACTION_QUERY_INVENTORY, { success: true, data: mockInventory(true) });
  await flush();
  transport.respond(IPC_CONSTANTS.ACTION_QUERY_POLICY_STATE, { success: true, data: policySummary });
  await flush();
  transport.respond(IPC_CONSTANTS.ACTION_QUERY_PREFLIGHT, { success: true, data: preflight });
  await retry;
  assert.equal(state.connectionState, "connected");
  assert.equal(state.inventory?.isMock, true);
  assert.equal(state.scanError, null);
});

test("mode.set success with a mismatched active mode is rejected", async () => {
  const { state, transport, session } = createHarness();
  const switching = session.switchMode("Real");

  transport.respond(IPC_CONSTANTS.ACTION_SET_MODE, { success: true, data: { mode: "Demo" } });
  await switching;

  assert.notEqual(state.scanError, null, "a host stuck in another mode must surface an error, never fake REAL");
  assert.deepEqual(transport.sent, [IPC_CONSTANTS.ACTION_SET_MODE]);
  assert.equal(state.inventory, null);
});

test("mode.set exception (timeout or transport failure) surfaces a controlled error", async () => {
  const failing: Sender = async () => {
    throw new Error("Tempo limite esgotado (10000ms).");
  };
  const { state, session } = createHarness(failing);
  const switching = session.switchMode("Real");

  await switching;
  assert.equal(state.scanError, "Tempo limite esgotado (10000ms).");
  assert.equal(state.inventory, null);
  assert.equal(state.isScanning, false);
});

test("dispose during flight freezes all state updates", async () => {
  const { state, transport, session } = createHarness();
  const switching = session.switchMode("Real");
  session.dispose();

  transport.respond(IPC_CONSTANTS.ACTION_SET_MODE, { success: true, data: { mode: "Real" } });
  await switching;

  assert.deepEqual(transport.sent, [IPC_CONSTANTS.ACTION_SET_MODE], "no machine query may be sent after dispose");
  assert.equal(state.inventory, null, "no response may apply after dispose");
  assert.equal(state.policySummary, null);
  assert.equal(state.preflight, null);
  assert.equal(state.scanError, null);
});

test("three rapid toggles leave exactly one winner with consistent state", async () => {
  const { state, transport, session } = createHarness();
  const first = session.switchMode("Real");
  const second = session.switchMode("Demo");
  const third = session.switchMode("Real");

  assert.equal(state.mode, "Real");

  transport.respond(IPC_CONSTANTS.ACTION_SET_MODE, { success: true, data: { mode: "Real" } });
  await first;
  transport.respond(IPC_CONSTANTS.ACTION_SET_MODE, { success: true, data: { mode: "Demo" } });
  await second;

  assert.equal(state.inventory === null, true, "superseded generations must not apply anything");

  transport.respond(IPC_CONSTANTS.ACTION_SET_MODE, { success: true, data: { mode: "Real" } });
  await flush();
  transport.respond(IPC_CONSTANTS.ACTION_QUERY_INVENTORY, { success: true, data: mockInventory(false) });
  await flush();
  transport.respond(IPC_CONSTANTS.ACTION_QUERY_POLICY_STATE, { success: true, data: policySummary });
  await flush();
  transport.respond(IPC_CONSTANTS.ACTION_QUERY_PREFLIGHT, { success: true, data: preflight });
  await third;

  assert.equal(state.mode, "Real");
  assert.equal(state.inventory?.isMock, undefined, "no DEMO data may exist in REAL mode");
  assert.equal(state.policySummary, policySummary);
  assert.equal(state.preflight, preflight);
  assert.equal(state.isScanning, false);
  assert.equal(state.scanError, null);
});

test("connection handshake reports connecting then connected only after a validated mode.set", async () => {
  const { state, transport, session } = createHarness();
  const switching = session.switchMode("Real");

  assert.equal(state.mode, "Real");
  assert.equal(state.connectionState, "connecting");

  transport.respond(IPC_CONSTANTS.ACTION_SET_MODE, { success: true, data: { mode: "Real" } });
  await flush();
  transport.respond(IPC_CONSTANTS.ACTION_QUERY_INVENTORY, { success: true, data: mockInventory(false) });
  await flush();
  transport.respond(IPC_CONSTANTS.ACTION_QUERY_POLICY_STATE, { success: true, data: policySummary });
  await flush();
  transport.respond(IPC_CONSTANTS.ACTION_QUERY_PREFLIGHT, { success: true, data: preflight });
  await switching;

  assert.deepEqual(state.connectionHistory, ["connecting", "connected"]);
  assert.equal(state.connectionState, "connected");
});

test("mode.set failure never reports a confirmed REAL connection", async () => {
  const { state, transport, session } = createHarness();
  const switching = session.switchMode("Real");

  transport.respond(IPC_CONSTANTS.ACTION_SET_MODE, { success: false, error: "Host rejeitou a alternância de modo." });
  await switching;

  assert.deepEqual(state.connectionHistory, ["connecting", "failed"]);
  assert.equal(state.connectionState, "failed");
  assert.equal(state.connectionHistory.includes("connected"), false);
});

test("divergent mode acknowledgement never reports a confirmed REAL connection", async () => {
  const { state, transport, session } = createHarness();
  const switching = session.switchMode("Real");

  transport.respond(IPC_CONSTANTS.ACTION_SET_MODE, { success: true, data: { mode: "Demo" } });
  await switching;

  assert.deepEqual(state.connectionHistory, ["connecting", "failed"]);
  assert.equal(state.connectionHistory.includes("connected"), false);
});

test("mode.set timeout exception never reports a confirmed REAL connection", async () => {
  const failing: Sender = async () => {
    throw new Error("Tempo limite esgotado (10000ms).");
  };
  const { state, session } = createHarness(failing);
  await session.switchMode("Real");

  assert.deepEqual(state.connectionHistory, ["connecting", "failed"]);
  assert.equal(state.connectionHistory.includes("connected"), false);
});

test("Strict Mode effect replay: setup, cleanup and setup yield a fully working session", async () => {
  const { state, transport } = createHarness();

  const buildSession = () =>
    new MachineDataSession(<T>(action: string, payload?: unknown) =>
      transport.handleRequest<T>({
        id: "req",
        version: IPC_CONSTANTS.PROTOCOL_VERSION,
        timestamp: ISO,
        type: "query",
        action,
        payload
      }),
      {
        onModeChange: (mode) => {
          state.mode = mode;
        },
        onConnectionState: (connection) => {
          state.connectionState = connection;
          state.connectionHistory.push(connection);
        },
        onInventory: (inventory) => {
          state.inventory = inventory;
        },
        onPolicySummary: (summary) => {
          state.policySummary = summary;
        },
        onPreflight: (snapshot) => {
          state.preflight = snapshot;
        },
        onScanError: (error) => {
          state.scanError = error;
        },
        onScanning: (scanning) => {
          state.isScanning = scanning;
        }
      }
    );

  const firstSession = buildSession();
  void firstSession.loadInitial();
  firstSession.dispose();

  const secondSession = buildSession();
  const secondLoad = secondSession.loadInitial();

  transport.respond(IPC_CONSTANTS.ACTION_QUERY_INVENTORY, { success: true, data: mockInventory(true) });
  await flush();
  assert.equal(state.inventory === null, true, "the disposed session's late response must be dropped");

  transport.respond(IPC_CONSTANTS.ACTION_QUERY_INVENTORY, { success: true, data: mockInventory(true) });
  await flush();
  transport.respond(IPC_CONSTANTS.ACTION_QUERY_POLICY_STATE, { success: true, data: policySummary });
  await flush();
  transport.respond(IPC_CONSTANTS.ACTION_QUERY_PREFLIGHT, { success: true, data: preflight });
  await secondLoad;

  assert.equal(state.inventory?.isMock, true, "the replayed session must load data normally");
  assert.equal(state.policySummary, policySummary);
  assert.equal(state.preflight, preflight);

  const switching = secondSession.switchMode("Real");
  transport.respond(IPC_CONSTANTS.ACTION_SET_MODE, { success: true, data: { mode: "Real" } });
  await flush();
  transport.respond(IPC_CONSTANTS.ACTION_QUERY_INVENTORY, { success: true, data: mockInventory(false) });
  await flush();
  transport.respond(IPC_CONSTANTS.ACTION_QUERY_POLICY_STATE, { success: true, data: policySummary });
  await flush();
  transport.respond(IPC_CONSTANTS.ACTION_QUERY_PREFLIGHT, { success: true, data: preflight });
  await switching;

  assert.equal(state.mode, "Real");
  assert.equal(state.inventory?.isMock, undefined);
  assert.equal(state.connectionState, "connected");
});

test("rapid toggles send each generation's queries only after its own mode.set acknowledgement", async () => {
  const { state, transport, session } = createHarness();
  const first = session.switchMode("Real");
  const second = session.switchMode("Demo");
  const third = session.switchMode("Real");

  assert.deepEqual(transport.sent, [IPC_CONSTANTS.ACTION_SET_MODE, IPC_CONSTANTS.ACTION_SET_MODE, IPC_CONSTANTS.ACTION_SET_MODE], "no machine query may be sent before a mode.set acknowledgement");

  transport.respond(IPC_CONSTANTS.ACTION_SET_MODE, { success: true, data: { mode: "Real" } });
  await first;
  transport.respond(IPC_CONSTANTS.ACTION_SET_MODE, { success: true, data: { mode: "Demo" } });
  await second;
  transport.respond(IPC_CONSTANTS.ACTION_SET_MODE, { success: true, data: { mode: "Real" } });
  await flush();

  assert.deepEqual(transport.sent.slice(3), [IPC_CONSTANTS.ACTION_QUERY_INVENTORY], "only the current generation queries the machine");

  transport.respond(IPC_CONSTANTS.ACTION_QUERY_INVENTORY, { success: true, data: mockInventory(false) });
  await flush();
  transport.respond(IPC_CONSTANTS.ACTION_QUERY_POLICY_STATE, { success: true, data: policySummary });
  await flush();
  transport.respond(IPC_CONSTANTS.ACTION_QUERY_PREFLIGHT, { success: true, data: preflight });
  await third;

  assert.equal(state.mode, "Real");
  assert.equal(state.inventory?.isMock, undefined);
  assert.equal(state.connectionState, "connected");
});

test("DemoBanner never shows the connected REAL seal while connecting or on failure", () => {
  const base = {
    mode: "Real" as OperatingMode,
    computerName: "REAL-PC",
    isWebView2Available: true
  };

  const connected = ReactDOMServer.renderToStaticMarkup(
    React.createElement(DemoBanner, { ...base, connectionState: "connected" as ConnectionHandshakeState })
  );
  assert.match(connected, /CONECTADO AO WINDOWS/);

  const connecting = ReactDOMServer.renderToStaticMarkup(
    React.createElement(DemoBanner, { ...base, connectionState: "connecting" as ConnectionHandshakeState })
  );
  assert.match(connecting, /CONECTANDO AO WINDOWS/);
  assert.equal(connecting.includes("CONECTADO AO WINDOWS"), false, "pending handshake must not display the confirmed seal");

  const failed = ReactDOMServer.renderToStaticMarkup(
    React.createElement(DemoBanner, { ...base, connectionState: "failed" as ConnectionHandshakeState })
  );
  assert.match(failed, /FALHA NA CONEXÃO AO WINDOWS/);
  assert.equal(failed.includes("CONECTADO AO WINDOWS"), false, "failed handshake must never display the confirmed seal");
  assert.equal(failed.includes("var(--success)"), false, "failed banner must not use the success color");

  const omitted = ReactDOMServer.renderToStaticMarkup(React.createElement(DemoBanner, { ...base }));
  assert.match(omitted, /CONECTADO AO WINDOWS/, "omitted connection state keeps backward-compatible connected behavior");

  const demo = ReactDOMServer.renderToStaticMarkup(
    React.createElement(DemoBanner, { ...base, mode: "Demo" as OperatingMode, connectionState: "failed" as ConnectionHandshakeState })
  );
  assert.match(demo, /MODO DEMONSTRAÇÃO/);
});

test("DemoBanner distinguishes a confirmed connection from verified data when the machine read fails", () => {
  const base = {
    mode: "Real" as OperatingMode,
    computerName: "REAL-PC",
    isWebView2Available: true,
    connectionState: "connected" as ConnectionHandshakeState
  };

  const withError = ReactDOMServer.renderToStaticMarkup(
    React.createElement(DemoBanner, { ...base, hasReadError: true })
  );
  assert.match(withError, /CONECTADO AO WINDOWS/, "connection confirmation itself remains visible");
  assert.match(withError, /leitura dos dados desta m\u00e1quina falhou/);
  assert.match(withError, /Nenhum dado real foi obtido ou verificado/, "failed read must disclaim verified real data");
  assert.equal(
    withError.includes("obtidos diretamente do sistema operacional"),
    false,
    "failed read must not claim data was obtained directly from the OS"
  );

  const withoutError = ReactDOMServer.renderToStaticMarkup(
    React.createElement(DemoBanner, { ...base, hasReadError: false })
  );
  assert.match(withoutError, /CONECTADO AO WINDOWS/);
  assert.match(withoutError, /obtidos diretamente do sistema operacional/);
  assert.equal(
    withoutError.includes("leitura dos dados desta m\u00e1quina falhou"),
    false,
    "successful read keeps the standard subtitle"
  );

  const omitted = ReactDOMServer.renderToStaticMarkup(React.createElement(DemoBanner, { ...base }));
  assert.match(omitted, /obtidos diretamente do sistema operacional/, "omitted hasReadError keeps backward-compatible subtitle");
});

test("processing counter stays true while any request is pending", () => {
  let processing = false;
  const counter = createProcessingCounter((value) => {
    processing = value;
  });

  counter.begin();
  counter.begin();
  counter.end();
  assert.equal(processing, true, "one request is still pending");

  counter.end();
  assert.equal(processing, false, "idle only after the last pending request completes");

  counter.end();
  assert.equal(processing, false, "no underflow re-enables processing");
});

test("MockDesktopAgent handles mode.set with C# dispatcher parity", async () => {
  const agent = new MockDesktopAgent();
  const envelope = (action: string, payload?: unknown): IpcEnvelope => ({
    id: "req",
    version: IPC_CONSTANTS.PROTOCOL_VERSION,
    timestamp: ISO,
    type: "query",
    action,
    payload
  });

  const real = await agent.handleRequest<{ mode: string }>(envelope(IPC_CONSTANTS.ACTION_SET_MODE, { mode: "Real" }));
  assert.equal(real.success, true);
  assert.equal(real.data?.mode, "Real");

  const demo = await agent.handleRequest<{ mode: string }>(envelope(IPC_CONSTANTS.ACTION_SET_MODE, { mode: "Demo" }));
  assert.equal(demo.success, true);
  assert.equal(demo.data?.mode, "Demo");

  const unknown = await agent.handleRequest<{ mode: string }>(envelope(IPC_CONSTANTS.ACTION_SET_MODE, { mode: "Bogus" }));
  assert.equal(unknown.success, true, "mock mirrors the C# dispatcher, which defaults unknown modes to Demo");
  assert.equal(unknown.data?.mode, "Demo");
});

test("wizard IPC rejects mismatched and unconfirmed modes without dispatching", async () => {
  const { session, transport } = createHarness();
  const baseline = IPC_CONSTANTS.ACTION_CREATE_BASELINE;
  const inventory = IPC_CONSTANTS.ACTION_QUERY_INVENTORY;
  assert.equal(await session.confirmMode("Demo"), null);
  await assert.rejects(session.sendInMode("Real", inventory));
  assert.deepEqual(transport.sent, []);

  const pending = session.confirmMode("Real");
  await assert.rejects(session.sendInMode("Demo", baseline));
  await assert.rejects(session.sendInMode("Real", inventory));
  transport.respond(IPC_CONSTANTS.ACTION_SET_MODE, { success: true, data: { mode: "Demo" } });
  assert.ok(await pending);
  await assert.rejects(session.sendInMode("Real", baseline));

  const timeout = session.confirmMode("Real");
  transport.respond(IPC_CONSTANTS.ACTION_SET_MODE, { success: false, error: "Timeout simulado" });
  assert.equal(await timeout, "Timeout simulado");
  await assert.rejects(session.sendInMode("Demo", inventory));
  assert.deepEqual(transport.sent, [IPC_CONSTANTS.ACTION_SET_MODE, IPC_CONSTANTS.ACTION_SET_MODE]);
});

test("wizard IPC dispatches only after matching mode acknowledgement and drops a stale response", async () => {
  const { session, transport } = createHarness();
  const switching = session.confirmMode("Real");
  transport.respond(IPC_CONSTANTS.ACTION_SET_MODE, { success: true, data: { mode: "Real" } });
  await flush();
  transport.respond(IPC_CONSTANTS.ACTION_QUERY_INVENTORY, { success: true, data: mockInventory(false) });
  await flush();
  transport.respond(IPC_CONSTANTS.ACTION_QUERY_POLICY_STATE, { success: true, data: policySummary });
  await flush();
  transport.respond(IPC_CONSTANTS.ACTION_QUERY_PREFLIGHT, { success: true, data: preflight });
  assert.equal(await switching, null);

  const wizardRead = session.sendInMode("Real", IPC_CONSTANTS.ACTION_QUERY_PREFLIGHT);
  const rejectingRead = assert.rejects(wizardRead);
  const leaving = session.confirmMode("Demo");
  transport.respond(IPC_CONSTANTS.ACTION_QUERY_PREFLIGHT, { success: true, data: preflight });
  await rejectingRead;
  transport.respond(IPC_CONSTANTS.ACTION_SET_MODE, { success: false, error: "Falha simulada" });
  assert.equal(await leaving, "Falha simulada");
});
