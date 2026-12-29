# Webhooks

## The handler

For frameworks with web-standard requests, such as Next.js, Hono, Remix and Bun:

```ts
export const POST = webhookHandler({ provider: paystack, store, onEvent });
```

For Express and `node:http`:

```ts
// Before app.use(express.json()): the signature covers the raw bytes.
app.post("/webhooks/paystack", nodeWebhookHandler({ provider: paystack, store, onEvent }));
app.use(express.json());
```

| Situation | Answer |
| --- | --- |
| Handled now or before | 200 |
| Not a valid event | 400 |
| Wrong or missing signature | 401 |
| Another copy is being handled right now | 409, so the provider tries again |
| `onEvent` threw | 500, so the provider tries again |

Pass `onError` to send problems to your logger.

## Remembering events

Providers send the same event more than once. `memoryStore()` is fine for tests and a single process, but it forgets everything on restart. In production, implement `WebhookStore` with your database:

- `begin(key)` claims an event in one atomic step. It returns `"start"`, `"busy"` or `"done"`.
- `finish(key)` marks it as done.
- `release(key)` gives it back after a failure.

Let claims expire after a minute or so. Otherwise a crash halfway loses the event.

No store can rule out a second run after a badly timed crash. Guard the change itself too, for example with `UPDATE orders SET paid = true WHERE id = ? AND paid = false`.

## Three rules

1. **Look the payment up before you deliver.** Flutterwave's `verif-hash` header proves that the sender knows your secret, but it does not protect the contents. Always call `verifyPayment`.
2. **Compare with your own records.** `assertPaid(payment, order)` checks the status, reference, currency and amount. Take the expected values from your database, never from the browser.
3. **Do not wait for a "failed" webhook.** Not every provider sends one for a declined card.

## Events

`payment.succeeded`, `payment.failed`, `transfer.succeeded`, `transfer.failed`, `transfer.reversed`, `refund.succeeded`, `refund.failed`, and `unknown` for everything else. `providerType` and `raw` keep the original.

A Monnify payment that was only partly paid arrives as `unknown`, with `payment.status` set to `partially_paid`, so it can't be mistaken for a completed one.

To check a webhook without the handler, call `provider.parseWebhook(rawBody, headers)`. It throws `WebhookSignatureError` for anything forged.
