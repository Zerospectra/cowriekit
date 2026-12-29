# Contributing

```sh
npm ci
npm test          # builds, then runs everything offline
npm run lint      # add -- --write to fix formatting
npm run coverage
```

To run the checks against the providers' own software:

```sh
git clone --depth 1 https://github.com/PaystackOSS/openapi ../paystack-openapi
npm run build
cd compat && npm ci --ignore-scripts
PAYSTACK_OPENAPI=../../paystack-openapi/dist/paystack.yaml npm test
```

## Most wanted

- **Sandbox reports.** Run `scripts/sandbox-check.mjs` with your test keys and open an issue with the output.
- **Real webhook samples** for anything listed under "Still to be confirmed" in [docs/verification.md](docs/verification.md).
- **Missing endpoints** that your app needs from the mock.
- **New providers.** Please open an issue first.

Remove keys and customer details from anything you post.

## Rules for code that touches money

- Amounts are integers in hundredths everywhere outside a provider file.
- Never retry a write automatically.
- Never report an uncertain payment as `succeeded`. Unrecognized statuses become `pending`.
- Link to the provider's documentation when you change how a provider behaves.

By taking part you agree to the [code of conduct](CODE_OF_CONDUCT.md).
