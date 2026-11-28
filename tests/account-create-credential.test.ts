import { test } from "node:test";
import assert from "node:assert/strict";
import {
  hasMatchingAccountCreateCredential,
  isValidRecoveryCredential
} from "../src/desktop/account-create-credential";
import { IPC_CONSTANTS } from "../src/desktop/contracts";
import { MockDesktopAgent } from "../src/desktop/mock-agent";

test("account creation requires 4–127 characters and an identical confirmation", () => {
  for (const length of [0, 1, 2, 3, 128]) {
    const password = "x".repeat(length);
    assert.equal(hasMatchingAccountCreateCredential(password, password), false);
  }

  for (const password of ["1234", "12345", "123456", "x".repeat(127), "  ç? "]) {
    assert.equal(hasMatchingAccountCreateCredential(password, password), true);
    assert.equal(hasMatchingAccountCreateCredential(password, password + " "), false);
  }

  assert.equal(hasMatchingAccountCreateCredential("abc\0", "abc\0"), false);
  assert.equal(hasMatchingAccountCreateCredential("  ç? ", "ç?"), false);
});

test("recovery accepts the existing short credential", () => {
  assert.equal(isValidRecoveryCredential("A1"), true);
  assert.equal(isValidRecoveryCredential(""), false);
  assert.equal(isValidRecoveryCredential("a\0bc"), false);
});

test("legacy account creation accepts a short credential verbatim without returning it", async () => {
  const agent = new MockDesktopAgent();
  const password = " bash ";
  const response = await agent.handleRequest({
    id: "account-create",
    version: IPC_CONSTANTS.PROTOCOL_VERSION,
    timestamp: new Date().toISOString(),
    type: "command",
    action: IPC_CONSTANTS.ACTION_CREATE_LOCAL_ACCOUNT,
    payload: { name: "AlunoTeste", password, isAdmin: false }
  });
  assert.equal(response.success, true);
  assert.equal(JSON.stringify(response).includes(password), false);
});
