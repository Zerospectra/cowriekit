# SDK

```ts
import { Flutterwave, Monnify, Paystack } from "cowriekit";

new Paystack({ secretKey });
new Flutterwave({ secretKey, webhookSecret });
new Monnify({ apiKey, secretKey, contractCode, sourceAccountNumber, sandbox: true });
```

Each also takes `baseUrl`, `timeoutMs` (default 30000), `retries` (default 2, reads only) and `fetch`. Every result has a `raw` field with the provider's original data.

## Amounts

Every amount is an integer in **hundredths** of the currency. NGN 2,500.50 is `250050`, whichever provider you use. `toMinor("2500.50")` and `toMajor(250050)` convert.

UGX, RWF, XOF and XAF follow the same rule but must be whole units, so XOF 100 is `10000`.

## References

Your reference identifies a payment or transfer everywhere. Use lowercase letters, digits and dashes, with at least 16 characters for transfers, and every provider will accept it. `newReference()` makes one.

Paystack is the strictest: no underscores in payment references, no capitals in transfer references.

## Transfers

**Save the reference before you send.** If the call times out, the money may have moved anyway:

```ts
const reference = newReference("payout");
await savePayout({ reference, status: "sending" });
try {
  await provider.createTransfer({
    reference,
    amount: 5000000,
    currency: "NGN",
    accountNumber,
    bankCode,
    accountName,
  });
} catch (error) {
  // Look it up by reference. Do not send it again under a new one.
  if (error instanceof CowrieError && error.outcomeUnknown) await provider.getTransfer(reference);
  else throw error;
}
```

A new transfer is usually `pending`. Wait for the webhook or call `getTransfer`. On Paystack and Monnify, accounts that require an OTP stay `pending` until you enter it in the provider's dashboard.

## Errors

| Error | Meaning |
| --- | --- |
| `ValidationError` | Your input was refused and nothing was sent |
| `ProviderError` | The provider said no. See `status` and `raw` |
| `NetworkError` | No answer in time |
| `WebhookSignatureError` | A forged or altered webhook |
| `PaymentMismatchError` | `assertPaid` failed |

Reads are retried on network errors, 429 and 5xx. **Writes are never retried.** `outcomeUnknown` is true when a write may have gone through despite the error.

## Fallback between providers

```ts
const payment = await createPaymentWithFallback([paystack, flutterwave], input);
await saveProvider(payment.reference, payment.provider);
```

It moves on only during outages, not when your input is refused. There is no version for transfers, because that could pay someone twice.

## Differences between providers

| | Paystack | Flutterwave | Monnify |
| --- | --- | --- | --- |
| Unopened checkout | `abandoned` | `verifyPayment` throws a 404 | `pending` |
| `redirectUrl` | optional | required | optional |
| Minimum payment | set by Paystack | set by Flutterwave | NGN 20 |
| Bank lists | NG, GH, ZA, KE | by country code | NG only |
| Bank transfers | NGN, GHS, ZAR | by currency | NGN only |
| `amount` on a payment | amount charged | amount requested | amount actually paid |
