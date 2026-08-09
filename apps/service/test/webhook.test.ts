import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import { verifyAndExtractDelivery, WebhookRejection } from "../src/providers/github/webhook.ts";

const secret = Buffer.alloc(32, 7);
const payload = Buffer.from(
  JSON.stringify({
    action: "opened",
    installation: { id: 22 },
    repository: { id: 33 },
    pull_request: { number: 44, title: "ignored by ingress" },
  }),
);

function signature(body: Uint8Array): string {
  return `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
}

function verify(overrides: Partial<Parameters<typeof verifyAndExtractDelivery>[0]> = {}) {
  return verifyAndExtractDelivery({
    rawBody: payload,
    webhookSecret: secret,
    maxBodyBytes: 1024,
    headers: {
      contentType: "application/json; charset=utf-8",
      deliveryId: "delivery-1",
      event: "pull_request",
      signature: signature(payload),
    },
    ...overrides,
  });
}

test("verifies the raw body before returning a bounded envelope", () => {
  assert.deepEqual(verify(), {
    deliveryId: "delivery-1",
    eventType: "pull_request",
    action: "opened",
    installationId: 22,
    repositoryId: 33,
    prNumber: 44,
    bodySha256: "48f9d08f6349d338d2493a0816e8b34f9b81f9f3cade186e3cb33c75b5aeb167",
  });
});

test("rejects a one-byte body mutation with the original signature", () => {
  const mutated = Buffer.from(payload);
  mutated[mutated.length - 2] = mutated[mutated.length - 2]! ^ 1;
  assert.throws(
    () => verify({ rawBody: mutated }),
    (error: unknown) => error instanceof WebhookRejection && error.code === "invalid_signature",
  );
});

test("rejects malformed, duplicate-looking, and missing signatures", () => {
  for (const supplied of [
    undefined,
    "sha256=nope",
    `${signature(payload)}, ${signature(payload)}`,
  ]) {
    assert.throws(
      () =>
        verify({
          headers: {
            contentType: "application/json",
            deliveryId: "delivery-1",
            event: "pull_request",
            signature: supplied,
          },
        }),
      (error: unknown) => error instanceof WebhookRejection && error.code === "invalid_signature",
    );
  }
});

test("rejects oversized or compressed bodies before parsing", () => {
  assert.throws(
    () => verify({ maxBodyBytes: payload.byteLength - 1 }),
    (error: unknown) => error instanceof WebhookRejection && error.code === "body_too_large",
  );
  assert.throws(
    () =>
      verify({
        headers: {
          contentEncoding: "gzip",
          contentType: "application/json",
          deliveryId: "delivery-1",
          event: "pull_request",
          signature: signature(payload),
        },
      }),
    (error: unknown) =>
      error instanceof WebhookRejection && error.code === "invalid_content_encoding",
  );
});

test("rejects unsupported actions after signature verification", () => {
  const body = Buffer.from(
    JSON.stringify({
      action: "closed",
      installation: { id: 22 },
      repository: { id: 33 },
      pull_request: { number: 44 },
    }),
  );
  assert.throws(
    () =>
      verify({
        rawBody: body,
        headers: {
          contentType: "application/json",
          deliveryId: "delivery-2",
          event: "pull_request",
          signature: signature(body),
        },
      }),
    (error: unknown) => error instanceof WebhookRejection && error.code === "unsupported_action",
  );
});

test("authenticates before revealing whether an event is supported", () => {
  assert.throws(
    () =>
      verify({
        headers: {
          contentType: "application/json",
          deliveryId: "delivery-1",
          event: "push",
          signature: `sha256=${"0".repeat(64)}`,
        },
      }),
    (error: unknown) => error instanceof WebhookRejection && error.code === "invalid_signature",
  );
});

test("rejects invalid configuration limits and malformed UTF-8", () => {
  assert.throws(() => verify({ maxBodyBytes: Number.NaN }), RangeError);
  const body = Buffer.from([0x7b, 0x22, 0x78, 0x22, 0x3a, 0x22, 0xff, 0x22, 0x7d]);
  assert.throws(
    () =>
      verify({
        rawBody: body,
        headers: {
          contentType: "application/json",
          deliveryId: "delivery-3",
          event: "pull_request",
          signature: signature(body),
        },
      }),
    (error: unknown) => error instanceof WebhookRejection && error.code === "invalid_json",
  );
});
