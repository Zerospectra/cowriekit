import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { ValidationError, WebhookSignatureError } from "./errors.js";
import type { Json } from "./http.js";
import type { HeadersLike } from "./types.js";

export function header(headers: HeadersLike, name: string): string | undefined {
  if (typeof (headers as { get?: unknown }).get === "function") {
    return (headers as { get(n: string): string | null }).get(name) ?? undefined;
  }
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === name) return Array.isArray(value) ? value[0] : value;
  }
  return undefined;
}

export function hmac(
  algorithm: "sha256" | "sha512",
  secret: string,
  body: string | Uint8Array,
  encoding: "hex" | "base64",
): string {
  return createHmac(algorithm, secret).update(body).digest(encoding);
}

/** Constant-time comparison. Hashing first hides length differences. */
export function safeEqual(a: string, b: string): boolean {
  const digest = (s: string) => createHash("sha256").update(s).digest();
  return timingSafeEqual(digest(a), digest(b));
}

export function requireRawBody(body: unknown): asserts body is string | Uint8Array {
  if (typeof body !== "string" && !(body instanceof Uint8Array)) {
    throw new ValidationError(
      "parseWebhook needs the raw request body (string or Buffer), not a parsed object",
    );
  }
}

export function parseBody(body: string | Uint8Array): Json {
  try {
    const text = typeof body === "string" ? body : Buffer.from(body).toString("utf8");
    const value: unknown = JSON.parse(text);
    if (value !== null && typeof value === "object") return value as Json;
  } catch {
    // Reported below.
  }
  throw new ValidationError("Webhook body is not a JSON object");
}

export function rejectSignature(reason: string): never {
  throw new WebhookSignatureError(`Webhook rejected: ${reason}`);
}
