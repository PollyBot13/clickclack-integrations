import { createHash, createHmac, timingSafeEqual } from "node:crypto";

const SIGNATURE_PATTERN = /^sha256=([a-f0-9]{64})$/;
const DELIVERY_PATTERN = /^[A-Za-z0-9-]{1,64}$/;
export class WebhookRejection extends Error {
  readonly code:
    | "body_too_large"
    | "invalid_content_encoding"
    | "invalid_content_type"
    | "invalid_delivery_id"
    | "invalid_json"
    | "invalid_signature"
    | "invalid_webhook_shape"
    | "unsupported_action"
    | "unsupported_event";
  readonly status: 400 | 401 | 413 | 415 | 422;

  constructor(
    code:
      | "body_too_large"
      | "invalid_content_encoding"
      | "invalid_content_type"
      | "invalid_delivery_id"
      | "invalid_json"
      | "invalid_signature"
      | "invalid_webhook_shape"
      | "unsupported_action"
      | "unsupported_event",
    status: 400 | 401 | 413 | 415 | 422,
  ) {
    super(code);
    this.code = code;
    this.status = status;
  }
}

export interface VerifiedDelivery {
  deliveryId: string;
  eventType: "pull_request";
  action: "opened" | "synchronize";
  installationId: number;
  repositoryId: number;
  prNumber: number;
  bodySha256: string;
}

interface WebhookHeaders {
  contentEncoding?: string;
  contentType?: string;
  deliveryId?: string;
  event?: string;
  signature?: string;
}

export function verifyAndExtractDelivery(input: {
  rawBody: Uint8Array;
  headers: WebhookHeaders;
  webhookSecret: Uint8Array;
  maxBodyBytes: number;
}): VerifiedDelivery {
  const { rawBody, headers, webhookSecret, maxBodyBytes } = input;
  if (!Number.isSafeInteger(maxBodyBytes) || maxBodyBytes <= 0) {
    throw new RangeError("maxBodyBytes must be a positive safe integer");
  }
  if (rawBody.byteLength > maxBodyBytes) {
    throw new WebhookRejection("body_too_large", 413);
  }
  if (headers.contentEncoding && headers.contentEncoding.toLowerCase() !== "identity") {
    throw new WebhookRejection("invalid_content_encoding", 415);
  }
  if (headers.contentType?.split(";", 1)[0]?.trim().toLowerCase() !== "application/json") {
    throw new WebhookRejection("invalid_content_type", 415);
  }
  if (webhookSecret.byteLength < 32) {
    throw new Error("webhook secret must contain at least 32 bytes");
  }

  const signatureMatch = headers.signature?.match(SIGNATURE_PATTERN);
  if (!signatureMatch) {
    throw new WebhookRejection("invalid_signature", 401);
  }
  const suppliedHex = signatureMatch[1];
  if (!suppliedHex) {
    throw new WebhookRejection("invalid_signature", 401);
  }
  const expected = createHmac("sha256", webhookSecret).update(rawBody).digest();
  const supplied = Buffer.from(suppliedHex, "hex");
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
    throw new WebhookRejection("invalid_signature", 401);
  }
  if (!headers.deliveryId || !DELIVERY_PATTERN.test(headers.deliveryId)) {
    throw new WebhookRejection("invalid_delivery_id", 400);
  }
  if (headers.event !== "pull_request") {
    throw new WebhookRejection("unsupported_event", 422);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(rawBody));
  } catch {
    throw new WebhookRejection("invalid_json", 400);
  }
  if (!isRecord(parsed)) {
    throw new WebhookRejection("invalid_webhook_shape", 400);
  }
  const action = parsed.action;
  if (action !== "opened" && action !== "synchronize") {
    throw new WebhookRejection("unsupported_action", 422);
  }
  const installationId = positiveSafeInteger(readPath(parsed, "installation", "id"));
  const repositoryId = positiveSafeInteger(readPath(parsed, "repository", "id"));
  const prNumber = positiveSafeInteger(readPath(parsed, "pull_request", "number"));
  if (!installationId || !repositoryId || !prNumber) {
    throw new WebhookRejection("invalid_webhook_shape", 400);
  }

  return {
    deliveryId: headers.deliveryId,
    eventType: "pull_request",
    action,
    installationId,
    repositoryId,
    prNumber,
    bodySha256: createHash("sha256").update(rawBody).digest("hex"),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readPath(value: Record<string, unknown>, key: string, child: string): unknown {
  const nested = value[key];
  return isRecord(nested) ? nested[child] : undefined;
}

function positiveSafeInteger(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}
