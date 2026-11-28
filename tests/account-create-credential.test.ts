import { test } from "node:test";
import assert from "node:assert/strict";
import { hasMatchingAccountCreateCredential } from "../src/desktop/account-create-credential";

test("create confirmation stays unavailable after clearing the credential", () => {
  assert.equal(hasMatchingAccountCreateCredential("", ""), false);
});

test("create confirmation requires a matching credential with the existing minimum", () => {
  const valid = "x".repeat(8);
  const short = "x".repeat(7);

  assert.equal(hasMatchingAccountCreateCredential(short, short), false);
  assert.equal(hasMatchingAccountCreateCredential(valid, ""), false);
  assert.equal(hasMatchingAccountCreateCredential(valid, "y".repeat(8)), false);
  assert.equal(hasMatchingAccountCreateCredential(valid, valid), true);
});
