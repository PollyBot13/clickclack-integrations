const MAX_ORIGIN_CHARACTERS = 2048;

export function canonicalizeClickClackOrigin(input: string): string {
  if (typeof input !== "string" || input.length === 0 || input.length > MAX_ORIGIN_CHARACTERS) {
    throw new Error("ClickClack origin must be a bounded non-empty string");
  }
  if (input !== input.trim()) {
    throw new Error("ClickClack origin must not contain surrounding whitespace");
  }

  const parsed = new URL(input);
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error("ClickClack origin must use HTTP or HTTPS");
  }
  if (
    parsed.username ||
    parsed.password ||
    /^[a-z][a-z0-9+.-]*:\/\/[^/]*@/iu.test(input) ||
    parsed.search ||
    parsed.hash ||
    /[?#]/u.test(input)
  ) {
    throw new Error("ClickClack origin must not include credentials, query, or fragment");
  }
  if (parsed.pathname !== "/") {
    throw new Error("ClickClack origin must not include a path");
  }

  const hostname = parsed.hostname.endsWith(".") ? parsed.hostname.slice(0, -1) : parsed.hostname;
  if (!hostname || /\s/u.test(hostname)) {
    throw new Error("ClickClack origin must include a valid hostname");
  }
  parsed.hostname = hostname;

  if (parsed.origin === "null") {
    throw new Error("ClickClack origin is invalid");
  }
  return parsed.origin;
}
