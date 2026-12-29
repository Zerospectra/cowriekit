# How cowriekit is verified

A mock is only useful if it behaves like the real thing. Tests that only compare our SDK with our own mock could share the same mistake, so there are independent checks too.

| Check | Paystack | Flutterwave v3 | Monnify |
| --- | --- | --- | --- |
| Requests match the published OpenAPI file | Yes | None published that we know of | Yes |
| The provider's own SDK works against the mock | No, its address is fixed | Yes, `flutterwave-node-v3` 1.4.1 | Yes, `monnify-nodejs-lib` 3.0.0 |
| Responses follow published samples | Yes | Yes | Yes |
| Confirmed against the live sandbox | **Not yet** | **Not yet** | **Not yet** |

The first two run from [`compat/`](../compat), kept apart so that those packages are never installed with cowriekit.

## Still to be confirmed

These come from general knowledge of the APIs, not from a file we could check:

- Webhook event names, contents and signature headers. The spec files do not describe them. Monnify's SDK confirms only its hash method.
- Filtering Flutterwave transfers with `?reference=`. cowriekit also compares the reference itself, so a wrong transfer is never returned.
- The name of Monnify's metadata field. Its SDK says `metaData` and its spec says `metadata`. cowriekit follows the SDK.
- Which status and message each provider uses for less common errors.

## Check it yourself

With a clone of this repository and your **test** keys:

```sh
npm ci && npm run build
PAYSTACK_SECRET_KEY=sk_test_... node scripts/sandbox-check.mjs
```

It also reads `FLUTTERWAVE_SECRET_KEY`, and `MONNIFY_API_KEY` with `MONNIFY_SECRET_KEY` and `MONNIFY_CONTRACT_CODE`. It lists banks, creates an unpaid checkout and looks it up. It never sends a transfer, and refuses keys that look live.

Please share the result in a sandbox report, including when everything passes.
