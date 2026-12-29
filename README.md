# cowriekit

**Test African payments on your laptop, with no account, no tunnel and no internet.**

cowriekit is a mock server for **Paystack**, **Flutterwave** and **Monnify**. It comes with a typed TypeScript SDK that gives all three the same API.

[![npm](https://img.shields.io/npm/v/cowriekit)](https://www.npmjs.com/package/cowriekit)
[![license](https://img.shields.io/npm/l/cowriekit)](LICENSE)

![The mock server's dashboard, listing payments, transfers and webhooks](docs/images/dashboard.png)

## Why

Testing one payment usually means a test account, a public tunnel for webhooks and a steady connection. So the hard cases often go untested: duplicate webhooks, underpayments, declined cards, and payouts that time out. With cowriekit, each of those takes one command.

- **Works with any language.** The mock speaks HTTP. Point your PHP, Python, Go or Node app at it.
- **Real flows.** A checkout page, redirects, signed webhooks, retries and replays.
- **Failures on demand.** Declines, underpayments, outages and duplicate deliveries.
- **Checked against the providers' own software.** See [how it is verified](docs/verification.md).
- **No runtime dependencies.** Node 20 or later.

> **Status: early (0.1).** Verified against the providers' published specs and SDKs, but not yet widely tested against their live sandboxes. Run the [sandbox check](docs/verification.md#check-it-yourself) with your own test keys before you go live.

## Start

```sh
npx cowriekit mock --webhook http://localhost:3000/webhooks/{provider}
```

Open <http://127.0.0.1:4010> for the dashboard, then change one setting in your app:

| Provider | Base URL | Test key |
| --- | --- | --- |
| Paystack | `http://127.0.0.1:4010/paystack` | `sk_test_cowriekit` |
| Flutterwave | `http://127.0.0.1:4010/flutterwave/v3` | `FLWSECK_TEST-cowriekit` |
| Monnify | `http://127.0.0.1:4010/monnify` | printed when it starts |

Or add `--env` to use the test keys you already have. Live keys are refused.

Drive it from the dashboard, the checkout page or another terminal:

```sh
npx cowriekit complete order-1042                    # the customer pays
npx cowriekit complete order-1043 --outcome failed   # the card is declined
npx cowriekit resend order-1042                      # the webhook arrives again
npx cowriekit fail-next paystack --count 3           # the provider is down
```

More in the [mock server guide](docs/mock-server.md).

## The SDK

```sh
npm install cowriekit
```

```ts
import { Paystack } from "cowriekit";

const paystack = new Paystack({ secretKey: process.env.PAYSTACK_SECRET_KEY! });

const { checkoutUrl } = await paystack.createPayment({
  amount: 500000, // NGN 5,000.00
  currency: "NGN",
  customer: { email: "ada@example.com" },
  reference: "order-1042",
  redirectUrl: "https://example.com/thanks",
});
```

`Flutterwave` and `Monnify` have the same methods:

| Method | What it does |
| --- | --- |
| `createPayment(input)` | Returns a checkout link |
| `verifyPayment(reference)` | Looks up a payment by your reference |
| `refundPayment({ reference, amount?, reason? })` | Refunds all or part of it |
| `createTransfer(input)` / `getTransfer(reference)` | Pays out to a bank account |
| `resolveAccount({ accountNumber, bankCode })` | Finds the account holder's name |
| `listBanks(country?)` / `getBalance(currency?)` | Bank codes, and what you can pay out |
| `parseWebhook(rawBody, headers)` | Checks the signature, then normalizes the event |

Every amount is an integer in hundredths, whichever provider you use. Details are in the [SDK guide](docs/sdk.md).

### Webhooks, done safely

```ts
import { assertPaid, webhookHandler } from "cowriekit";

// Next.js: app/webhooks/paystack/route.ts
export const POST = webhookHandler({
  provider: paystack,
  store, // remembers handled events
  async onEvent(event) {
    if (event.type !== "payment.succeeded") return;
    const order = await findOrder(event.payment!.reference);
    // Checks the status, reference, currency and amount.
    assertPaid(await paystack.verifyPayment(order.reference), order);
    await markPaid(order);
  },
});
```

Forged events get a 401, duplicates are skipped, and if your code throws, the provider sends the event again. `nodeWebhookHandler` does the same for Express. See the [webhook guide](docs/webhooks.md).

## Examples

- [`shop.mjs`](examples/shop.mjs): a complete offline shop
- [`python_app.py`](examples/python_app.py): the mock from Python
- [`webhook.php`](examples/webhook.php): receiving webhooks in PHP

## Contributing

Sandbox reports are the most useful contribution right now. See [CONTRIBUTING.md](CONTRIBUTING.md).

cowriekit is independent, and is not affiliated with or endorsed by Paystack, Flutterwave or Monnify. [MIT licensed](LICENSE).
