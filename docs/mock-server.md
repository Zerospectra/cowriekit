# Mock server

```sh
npx cowriekit mock [--port 4010] [--webhook <url>] [--copies 1] [--retries 0] [--env]
```

| Option | What it does |
| --- | --- |
| `--webhook` | Where webhooks go. `{provider}` becomes `paystack`, `flutterwave` or `monnify` |
| `--copies 2` | Sends every webhook twice, to test duplicates |
| `--retries 3` | Tries again when your app does not answer with a 2xx |
| `--env` | Accepts your own test keys from the environment. Live keys are refused |
| `--host` | Address to listen on. Keep the default: the mock is not built for public networks |

Everything is kept in memory and is gone when it stops.

## Commands

| Command | What it does |
| --- | --- |
| `complete <reference>` | Finishes a payment. `--outcome success`, `failed`, `abandoned` or `underpaid` |
| `complete-transfer <reference>` | Settles a transfer. `--outcome success` or `failed` |
| `resend <reference>` | Sends the last webhook again |
| `fail-next <provider>` | Fails the next calls. `--count 3 --status 503` |
| `state` | Prints everything as JSON |

Any language can send the same commands over HTTP:

```sh
curl http://127.0.0.1:4010/__mock/complete \
  -H 'content-type: application/json' \
  -d '{"reference":"order-1042","outcome":"failed"}'
```

The paths are `/__mock/state` (GET) and `/__mock/complete`, `complete-transfer`, `resend`, `fail-next` and `reset` (POST).

## In automated tests

```ts
import { Paystack } from "cowriekit";
import { startMockServer } from "cowriekit/mock";

const mock = await startMockServer({ webhookUrl: "http://localhost:3000/webhooks/{provider}" });
const paystack = new Paystack({
  ...mock.credentials.paystack,
  baseUrl: mock.baseUrl("paystack"),
});

await mock.completePayment("order-1");
await mock.completePayment("order-2", "failed");
await mock.completeTransfer("payout-0000000001", "failed");
await mock.resendWebhook("order-1");
mock.failNext("paystack", 2);
mock.deliveries; // every webhook, with your app's answer
mock.reset();
await mock.close();
```

It picks a free port, so test files can run in parallel. The completing calls return after your app has answered the webhook, so there is nothing to wait for.

## Behavior worth knowing

- **Declined cards.** Only Flutterwave sends a webhook. For the others, use the redirect or look the payment up.
- **Unopened checkouts.** Paystack says `abandoned`, Monnify says `PENDING`, and Flutterwave says 404.
- **Underpayment.** Available for Monnify, where customers can send the wrong amount by bank transfer.
- **Bank accounts.** Any 10-digit number works with bank codes `033`, `044`, `057` and `058`.
- **Balances.** Each provider starts with 1,000,000.00. Transfers use it up, and failed ones return it.

## What it covers

| Area | Paystack | Flutterwave v3 | Monnify |
| --- | --- | --- | --- |
| Start a payment | `POST /transaction/initialize` | `POST /payments` | `POST /api/v1/merchant/transactions/init-transaction` |
| Look one up | `GET /transaction/verify/:reference`, `GET /transaction/:id`, `GET /transaction` | `GET /transactions/verify_by_reference`, `GET /transactions/:id/verify` | `GET /api/v2/merchant/transactions/query`, `GET /api/v2/transactions/:reference` |
| Refund | `POST /refund`, `GET /refund/:id` | `POST /transactions/:id/refund` | `POST /api/v1/refunds/initiate-refund`, `GET /api/v1/refunds/:reference` |
| Transfer | `POST /transferrecipient`, `POST /transfer`, `GET /transfer/verify/:reference` | `POST /transfers`, `GET /transfers`, `GET /transfers/:id` | `POST /api/v2/disbursements/single`, `GET /api/v2/disbursements/single/summary` |
| Banks | `GET /bank`, `GET /bank/resolve` | `GET /banks/:country`, `POST /accounts/resolve` | `GET /api/v1/banks`, `GET /api/v2/disbursements/account/validate` |
| Balance | `GET /balance` | `GET /balances/:currency` | `GET /api/v2/disbursements/wallet-balance` |

Anything else gets a 404 that names the missing endpoint. Not covered yet: subscriptions, direct card charges, virtual accounts, split payments, refund webhooks and Flutterwave v4.
