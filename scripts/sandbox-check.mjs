// Checks cowriekit against real provider sandboxes. Never moves money.
import { Flutterwave, Monnify, Paystack, ProviderError } from "../dist/esm/index.js";

const env = process.env;
const targets = [];
if (env.PAYSTACK_SECRET_KEY) {
  if (!env.PAYSTACK_SECRET_KEY.startsWith("sk_test_"))
    throw new Error("PAYSTACK_SECRET_KEY must start with sk_test_");
  targets.push(new Paystack({ secretKey: env.PAYSTACK_SECRET_KEY }));
}
if (env.FLUTTERWAVE_SECRET_KEY) {
  if (!env.FLUTTERWAVE_SECRET_KEY.startsWith("FLWSECK_TEST"))
    throw new Error("FLUTTERWAVE_SECRET_KEY must start with FLWSECK_TEST");
  targets.push(new Flutterwave({ secretKey: env.FLUTTERWAVE_SECRET_KEY }));
}
if (env.MONNIFY_API_KEY) {
  targets.push(
    new Monnify({
      apiKey: env.MONNIFY_API_KEY,
      secretKey: env.MONNIFY_SECRET_KEY,
      contractCode: env.MONNIFY_CONTRACT_CODE,
      sandbox: true,
    }),
  );
}
if (targets.length === 0) {
  console.error(
    "Set PAYSTACK_SECRET_KEY, FLUTTERWAVE_SECRET_KEY, or MONNIFY_API_KEY with MONNIFY_SECRET_KEY and MONNIFY_CONTRACT_CODE.",
  );
  process.exit(1);
}

let failed = false;
for (const p of targets) {
  const step = async (name, run) => {
    try {
      console.log(`ok    ${p.name}  ${name}: ${await run()}`);
    } catch (error) {
      failed = true;
      console.log(`FAIL  ${p.name}  ${name}: ${error.message}`);
    }
  };
  let reference;
  await step("list banks", async () => {
    const banks = await p.listBanks();
    if (!banks[0]?.name || !banks[0]?.code) throw new Error("unexpected bank shape");
    return `${banks.length} banks`;
  });
  await step("create checkout", async () => {
    const made = await p.createPayment({
      amount: 10000,
      currency: "NGN",
      customer: { email: "test@example.com" },
      redirectUrl: "https://example.com/done",
      metadata: { check: "cowriekit" },
    });
    reference = made.reference;
    new URL(made.checkoutUrl);
    return made.checkoutUrl;
  });
  if (reference) {
    await step("look up unpaid checkout", async () => {
      try {
        const { status, metadata } = await p.verifyPayment(reference);
        if (status !== "pending" && status !== "abandoned")
          throw new Error(`unexpected status ${status}`);
        const kept = metadata?.check === "cowriekit";
        return `${status}, metadata ${kept ? "kept" : "NOT returned (please report this)"}`;
      } catch (error) {
        if (
          p.name === "flutterwave" &&
          error instanceof ProviderError &&
          [400, 404].includes(error.status)
        ) {
          return "no transaction yet, as expected";
        }
        throw error;
      }
    });
  }
}
process.exitCode = failed ? 1 : 0;
