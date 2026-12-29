import { NetworkError, PaymentMismatchError, ProviderError, ValidationError } from "./errors.js";
import type { CreatedPayment, CreatePaymentInput, Payment, PaymentProvider } from "./types.js";
import { newReference } from "./util.js";

/**
 * Throws unless the payment succeeded for the right order, currency and at least
 * the expected amount. Compare against your own database, never against values
 * that came from the browser.
 */
export function assertPaid(
  payment: Payment,
  expected: { reference: string; amount: number; currency: string },
): void {
  const problem =
    payment.status !== "succeeded"
      ? `status is ${payment.status}`
      : payment.reference !== expected.reference
        ? `reference is ${payment.reference}`
        : payment.currency !== expected.currency
          ? `currency is ${payment.currency}`
          : !(payment.amount >= expected.amount)
            ? `amount is ${payment.amount}, expected ${expected.amount}`
            : undefined;
  if (problem) {
    throw new PaymentMismatchError(`Payment ${expected.reference} not accepted: ${problem}`);
  }
}

/**
 * Tries each provider in turn until one returns a checkout link. Moves on only
 * for outages (network errors, 429 and 5xx), not for rejected input. This is safe
 * for payments because creating a checkout never charges anyone. There is no
 * transfer version on purpose: falling back there could pay someone twice.
 */
export async function createPaymentWithFallback(
  providers: readonly PaymentProvider[],
  input: CreatePaymentInput,
): Promise<CreatedPayment> {
  if (providers.length === 0) throw new ValidationError("Pass at least one provider");
  const withReference = { ...input, reference: input.reference ?? newReference() };
  let last: unknown;
  for (const provider of providers) {
    try {
      return await provider.createPayment(withReference);
    } catch (error) {
      const outage =
        error instanceof NetworkError ||
        (error instanceof ProviderError && (error.status === 429 || error.status >= 500));
      if (!outage) throw error;
      last = error;
    }
  }
  throw last;
}
