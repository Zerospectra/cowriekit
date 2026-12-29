import { createHash, randomUUID } from "node:crypto";
import { ValidationError } from "./errors.js";
import { checkAmount } from "./money.js";
import type { CreatePaymentInput, CreateTransferInput } from "./types.js";

/**
 * A unique reference that every supported provider accepts: lowercase letters,
 * digits and dashes only.
 */
export function newReference(prefix = "ck"): string {
  return `${prefix}-${randomUUID().replace(/-/g, "")}`;
}

export function requireSecret(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new ValidationError(`${label} is required`);
  }
  return value;
}

export function checkReference(reference: string): void {
  if (typeof reference !== "string" || !/^[A-Za-z0-9._=-]{1,100}$/.test(reference)) {
    throw new ValidationError(
      "reference must be 1 to 100 characters: letters, digits and . _ = - only",
    );
  }
}

export function checkPayment(input: CreatePaymentInput): string {
  checkAmount(input.amount, input.currency);
  if (!/^[^\s@]+@[^\s@]+$/.test(input.customer?.email ?? "")) {
    throw new ValidationError("customer.email must be an email address");
  }
  const reference = input.reference ?? newReference();
  checkReference(reference);
  return reference;
}

export function checkTransfer(input: CreateTransferInput): void {
  checkAmount(input.amount, input.currency);
  checkReference(input.reference);
  requireSecret(input.accountNumber, "accountNumber");
  requireSecret(input.bankCode, "bankCode");
  requireSecret(input.accountName, "accountName");
}

/** Prefers the provider's own id. Falls back to the body, which redeliveries repeat. */
export function eventKey(
  provider: string,
  type: string,
  id: unknown,
  rawBody: string | Uint8Array,
): string {
  const suffix =
    optionalString(id) ?? `sha256-${createHash("sha256").update(rawBody).digest("hex")}`;
  return `${provider}:${type}:${suffix}`;
}

export function optionalString(value: unknown): string | undefined {
  return value === null || value === undefined || value === "" ? undefined : String(value);
}

/** Some APIs return metadata as an object, others as a JSON string or "". */
export function readMetadata(value: unknown): Record<string, unknown> | undefined {
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return undefined;
    }
  }
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}
