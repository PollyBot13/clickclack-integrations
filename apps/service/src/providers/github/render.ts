import { createHash } from "node:crypto";

// Provider controls and every Unicode default-ignorable code point must be
// neutralized before Markdown rendering.
/* oxlint-disable eslint/no-control-regex */
const CONTROL_OR_DEFAULT_IGNORABLE =
  /[\u0000-\u001f\u007f-\u009f]|\p{Default_Ignorable_Code_Point}/gu;
/* oxlint-enable eslint/no-control-regex */
const MARKDOWN_PUNCTUATION = /([\\`*_{}[\]()<>#+.!|~-])/gu;
const URL_SCHEME = /\b([a-z][a-z0-9+.-]{1,31}):\/\//giu;
const BARE_WWW = /\bwww\./giu;
const GITHUB_SLUG = /^[A-Za-z0-9](?:[A-Za-z0-9_.-]{0,98}[A-Za-z0-9])?$/;
const textEncoder = new TextEncoder();

export interface PullRequestCard {
  repositoryOwner: string;
  repositoryName: string;
  repositoryId: number;
  number: number;
  title: string;
  author: string;
  baseBranch: string;
  headBranch: string;
  headSha: string;
  state: "open" | "draft";
  providerUpdatedAt: string;
}

export interface RenderedCard {
  body: string;
  fingerprint: string;
}

export function renderPullRequestCard(card: PullRequestCard): RenderedCard {
  if (!Number.isSafeInteger(card.repositoryId) || card.repositoryId <= 0) {
    throw new RangeError("repositoryId must be a positive safe integer");
  }
  if (!Number.isSafeInteger(card.number) || card.number <= 0) {
    throw new RangeError("number must be a positive safe integer");
  }
  if (!GITHUB_SLUG.test(card.repositoryOwner) || !GITHUB_SLUG.test(card.repositoryName)) {
    throw new Error("authoritative GitHub repository coordinates are invalid");
  }
  if (!/^[a-f0-9]{7,64}$/i.test(card.headSha)) {
    throw new Error("headSha is invalid");
  }
  if (card.state !== "open" && card.state !== "draft") {
    throw new Error("state is invalid");
  }
  if (!Number.isFinite(Date.parse(card.providerUpdatedAt))) {
    throw new Error("providerUpdatedAt must be an ISO timestamp");
  }

  const repository = `${card.repositoryOwner}/${card.repositoryName}`;
  const canonicalUrl = `https://github.com/${encodeURIComponent(card.repositoryOwner)}/${encodeURIComponent(card.repositoryName)}/pull/${card.number}`;
  const body = [
    `**${escapeProviderText(repository, 200)} #${card.number}** — ${escapeProviderText(card.title, 240)}`,
    `State: **${card.state}** · Author: ${escapeProviderText(card.author, 80)}`,
    `Branches: ${escapeProviderText(card.baseBranch, 120)} ← ${escapeProviderText(card.headBranch, 120)}`,
    `Head: \`${card.headSha.slice(0, 12)}\` · Repository ID: \`${card.repositoryId}\``,
    `[Open on GitHub](${canonicalUrl})`,
    `Updated on GitHub: ${new Date(card.providerUpdatedAt).toISOString()}`,
  ].join("\n");

  if (textEncoder.encode(body).byteLength > 4096) {
    throw new Error("rendered card exceeds the aggregate byte limit");
  }
  return {
    body,
    fingerprint: createHash("sha256").update(body, "utf8").digest("hex"),
  };
}

export function rootNonce(repositoryId: number, prNumber: number): string {
  if (
    !Number.isSafeInteger(repositoryId) ||
    repositoryId <= 0 ||
    !Number.isSafeInteger(prNumber) ||
    prNumber <= 0
  ) {
    throw new RangeError("repositoryId and prNumber must be positive safe integers");
  }
  return `gh:${repositoryId}:pr:${prNumber}:root`;
}

export function escapeProviderText(
  value: string,
  maxRunes: number,
  maxBytes = maxRunes * 4,
): string {
  if (!Number.isInteger(maxRunes) || maxRunes <= 0 || !Number.isInteger(maxBytes) || maxBytes < 3) {
    throw new RangeError("positive rune and byte limits are required");
  }
  if (typeof value !== "string") {
    throw new TypeError("provider field must be a string");
  }
  const rawByteLimit = Math.max(maxBytes * 16, 4096);
  if (value.length > rawByteLimit) {
    throw new Error("provider field exceeds the pre-normalization character limit");
  }
  if (textEncoder.encode(value).byteLength > rawByteLimit) {
    throw new Error("provider field exceeds the pre-normalization byte limit");
  }
  const normalized = value
    .normalize("NFKC")
    .replace(CONTROL_OR_DEFAULT_IGNORABLE, "�")
    .replace(/&/gu, "＆")
    .replace(/@/gu, "＠")
    .replace(URL_SCHEME, "$1:／／")
    .replace(BARE_WWW, "www․")
    .replace(MARKDOWN_PUNCTUATION, "\\$1")
    .replace(/\s+/gu, " ")
    .trim();
  const runes = Array.from(normalized);
  if (runes.length <= maxRunes && textEncoder.encode(normalized).byteLength <= maxBytes) {
    return normalized;
  }
  const kept: string[] = [];
  for (const rune of runes) {
    if (kept.length >= maxRunes - 1) {
      break;
    }
    const candidate = `${kept.join("")}${rune}…`;
    if (textEncoder.encode(candidate).byteLength > maxBytes) {
      break;
    }
    kept.push(rune);
  }
  return `${kept.join("")}…`;
}
