import assert from "node:assert/strict";
import { test } from "node:test";
import { canonicalizeClickClackOrigin } from "../src/security/origin.ts";

test("canonicalizes ClickClack origins with URL parser semantics", () => {
  assert.equal(
    canonicalizeClickClackOrigin("HTTPS://CLICKCLACK.TEST:0443/"),
    "https://clickclack.test",
  );
  assert.equal(canonicalizeClickClackOrigin("https://clickclack.test."), "https://clickclack.test");
  assert.equal(canonicalizeClickClackOrigin("http://[::1]:8123"), "http://[::1]:8123");
});

test("rejects origin components that can redirect authority", () => {
  for (const origin of [
    " https://clickclack.test",
    "https://clickclack.test ",
    "ftp://clickclack.test",
    "https://user@clickclack.test",
    "https://clickclack.test/path",
    "https://clickclack.test?",
    "https://clickclack.test#",
    "https://clickclack.test:bad",
  ]) {
    assert.throws(() => canonicalizeClickClackOrigin(origin), origin);
  }
});
