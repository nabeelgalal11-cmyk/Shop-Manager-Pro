import assert from "node:assert/strict";
import test from "node:test";
import { createUnsubscribeToken, verifyUnsubscribeToken } from "../src/lib/outreach-tokens.js";

test("unsubscribe tokens are signed, customer-scoped, and reject tampering", () => {
  const previous = process.env.OUTREACH_UNSUBSCRIBE_SECRET;
  process.env.OUTREACH_UNSUBSCRIBE_SECRET = "test-only-secret";
  try {
    const token = createUnsubscribeToken(42);
    assert.equal(verifyUnsubscribeToken(token), 42);
    assert.equal(verifyUnsubscribeToken(token.replace(/.$/, token.endsWith("a") ? "b" : "a")), null);
    assert.equal(verifyUnsubscribeToken("v1.0.invalid"), null);
  } finally {
    if (previous === undefined) delete process.env.OUTREACH_UNSUBSCRIBE_SECRET;
    else process.env.OUTREACH_UNSUBSCRIBE_SECRET = previous;
  }
});
