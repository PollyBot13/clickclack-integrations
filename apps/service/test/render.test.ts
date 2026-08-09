import assert from "node:assert/strict";
import { test } from "node:test";
import {
  escapeProviderText,
  renderPullRequestCard,
  rootNonce,
} from "../src/providers/github/render.ts";

test("freezes the author-global root nonce grammar", () => {
  assert.equal(rootNonce(33, 44), "gh:33:pr:44:root");
  assert.throws(() => rootNonce(0, 44), RangeError);
});

test("neutralizes Markdown, mentions, controls, bidi, and provider URLs", () => {
  const escaped = escapeProviderText(
    "@alice ![track](https://evil.test/x) <b>ok</b>\u0000\u202E www.evil.test",
    200,
  );
  assert.equal(
    escaped,
    "＠alice \\!\\[track\\]\\(https:／／evil\\.test/x\\) \\<b\\>ok\\</b\\>�� www․evil\\.test",
  );
  assert.doesNotMatch(escaped, /@|https:\/\/|www\./u);
});

test("renders exactly one locally constructed canonical link", () => {
  const rendered = renderPullRequestCard({
    repositoryOwner: "openclaw",
    repositoryName: "clickclack",
    repositoryId: 33,
    number: 44,
    title: "Fix [link](https://evil.test) @alice",
    author: "mallory",
    baseBranch: "main",
    headBranch: "feature/![x](https://evil.test/pixel)",
    headSha: "abcdef0123456789",
    state: "open",
    providerUpdatedAt: "2026-08-09T16:00:00Z",
  });
  const destinations = [...rendered.body.matchAll(/\]\(([^)]+)\)/gu)].map((match) => match[1]);
  assert.deepEqual(destinations, ["https://github.com/openclaw/clickclack/pull/44"]);
  assert.equal(
    Buffer.byteLength(rendered.body),
    new TextEncoder().encode(rendered.body).byteLength,
  );
  assert.match(rendered.fingerprint, /^[a-f0-9]{64}$/u);
});

test("bounds oversized multibyte fields by Unicode code point", () => {
  const value = escapeProviderText("🦞".repeat(20), 8);
  assert.equal(Array.from(value).length, 8);
  assert.equal(value, `${"🦞".repeat(7)}…`);
  assert.equal(escapeProviderText("ééé", 10, 5), "é…");
  assert.throws(() => escapeProviderText("a".repeat(20_000), 10), /pre-normalization/);
});

test("rejects runtime state values that bypass the TypeScript union", () => {
  assert.throws(
    () =>
      renderPullRequestCard({
        repositoryOwner: "openclaw",
        repositoryName: "clickclack",
        repositoryId: 33,
        number: 44,
        title: "Safe",
        author: "safe",
        baseBranch: "main",
        headBranch: "feature",
        headSha: "abcdef0123456789",
        state: "@everyone **owned**" as "open",
        providerUpdatedAt: "2026-08-09T16:00:00Z",
      }),
    /state is invalid/,
  );
});

test("keeps the desired body and fingerprint stable across duplicate hints", () => {
  const card = {
    repositoryOwner: "openclaw",
    repositoryName: "clickclack",
    repositoryId: 33,
    number: 44,
    title: "Stable",
    author: "safe",
    baseBranch: "main",
    headBranch: "feature",
    headSha: "abcdef0123456789",
    state: "open" as const,
    providerUpdatedAt: "2026-08-09T16:00:00Z",
  };
  assert.deepEqual(renderPullRequestCard(card), renderPullRequestCard({ ...card }));
});

test("neutralizes default-ignorable format characters and HTML entities", () => {
  assert.equal(
    escapeProviderText("pay\u200Bpal\uFE0F\u{E0061}\u{E0100} ＆ &#64;alice", 80),
    "pay�pal��� ＆ ＆\\#64;alice",
  );
});

test("neutralizes the complete Unicode default-ignorable property", () => {
  const property = /\p{Default_Ignorable_Code_Point}/u;
  const codePoints: string[] = [];
  for (let codePoint = 0; codePoint <= 0x10ffff; codePoint += 1) {
    const value = String.fromCodePoint(codePoint);
    if (property.test(value)) {
      codePoints.push(value);
    }
  }
  const escaped = escapeProviderText(codePoints.join(""), 5000, 20_000);
  assert.doesNotMatch(escaped, property);
  assert.equal(escapeProviderText(`a${String.fromCodePoint(0xe0100)}b`, 40), "a�b");
});
