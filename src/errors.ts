import type { ProviderName } from "./types.js";

export class CowrieError extends Error {
  /** True when a write may have been carried out despite the error. */
  readonly outcomeUnknown: boolean = false;
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = new.target.name;
  }
}

/** The input was rejected before any request was sent. */
export class ValidationError extends CowrieError {}

/** The webhook did not come from the provider, or its body was changed. */
export class WebhookSignatureError extends CowrieError {}

/** A payment did not match what you expected to be paid. */
export class PaymentMismatchError extends CowrieError {}

/** The provider answered with an error. */
export class ProviderError extends CowrieError {
  readonly provider: ProviderName;
  readonly status: number;
  readonly raw: unknown;
  override readonly outcomeUnknown: boolean;
  constructor(provider: ProviderName, status: number, message: string, raw: unknown) {
    super(`${provider}: ${message}`);
    this.provider = provider;
    this.status = status;
    this.raw = raw;
    this.outcomeUnknown = status >= 500;
  }
}

/**
 * No usable answer arrived (timeout, dropped connection). A write may still
 * have gone through: look it up by reference before trying again.
 */
export class NetworkError extends CowrieError {
  readonly provider: ProviderName;
  override readonly outcomeUnknown = true;
  constructor(provider: ProviderName, message: string, options?: ErrorOptions) {
    super(`${provider}: ${message}`, options);
    this.provider = provider;
  }
}
