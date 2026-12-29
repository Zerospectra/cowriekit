import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { after, before, beforeEach, describe, test } from "node:test";
import {
  assertPaid,
  createPaymentWithFallback,
  Flutterwave,
  Monnify,
  NetworkError,
  PaymentMismatchError,
  Paystack,
  ProviderError,
  toMajor,
  toMinor,
  ValidationError,
  WebhookSignatureError,
} from "cowriekit";
import { MOCK_CREDENTIALS, startMockServer } from "cowriekit/mock";

const received = [];
const app = createServer(async (req, res) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  received.push({ path: req.url, headers: req.headers, body: Buffer.concat(chunks) });
  res.end("ok");
});
let mock, all;

before(async () => {
  await new Promise((r) => app.listen(0, "127.0.0.1", r));
  mock = await startMockServer({
    webhookUrl: `http://127.0.0.1:${app.address().port}/{provider}`,
    webhookCopies: 2,
  });
  all = {
    paystack: new Paystack({ ...MOCK_CREDENTIALS.paystack, baseUrl: mock.baseUrl("paystack") }),
    flutterwave: new Flutterwave({
      ...MOCK_CREDENTIALS.flutterwave,
      baseUrl: mock.baseUrl("flutterwave"),
    }),
    monnify: new Monnify({ ...MOCK_CREDENTIALS.monnify, baseUrl: mock.baseUrl("monnify") }),
  };
});
after(async () => {
  await mock.close();
  app.close();
});
beforeEach(() => {
  mock.reset();
  received.length = 0;
});

const order = (extra) => ({
  amount: 250050,
  currency: "NGN",
  customer: { email: "ada@example.com", name: "Ada" },
  redirectUrl: "http://localhost/done",
  metadata: { orderId: "42" },
  ...extra,
});

for (const name of ["paystack", "flutterwave", "monnify"]) {
  describe(name, () => {
    test("pays, sends signed webhooks, verifies and refunds", async () => {
      const p = all[name];
      const created = await p.createPayment(order({ reference: "order-1" }));
      assert.equal(created.reference, "order-1");
      assert.match(await (await fetch(created.checkoutUrl)).text(), /NGN 2,500\.50/);

      const paid = await fetch(created.checkoutUrl, {
        method: "POST",
        body: new URLSearchParams({ outcome: "success" }),
        redirect: "manual",
      });
      assert.equal(paid.status, 303);
      assert.match(paid.headers.get("location"), /order-1/);

      const payment = await p.verifyPayment("order-1");
      assert.equal(payment.status, "succeeded");
      assert.equal(payment.amount, 250050);
      assert.equal(payment.metadata.orderId, "42");
      assertPaid(payment, { reference: "order-1", amount: 250050, currency: "NGN" });

      assert.equal(received.length, 2);
      const events = received.map((r) => p.parseWebhook(r.body, r.headers));
      assert.equal(events[0].type, "payment.succeeded");
      assert.equal(events[0].payment.amount, 250050);
      assert.equal(events[0].payment.reference, "order-1");
      assert.equal(events[0].idempotencyKey, events[1].idempotencyKey);
      // Fetch-style Headers and string bodies work too.
      p.parseWebhook(received[0].body.toString(), new Headers(received[0].headers));

      const refund = await p.refundPayment({ reference: "order-1", amount: 5000 });
      assert.equal(refund.amount, 5000);
      assert.equal(refund.paymentReference, "order-1");
      assert.equal(refund.currency, "NGN");
      await assert.rejects(
        p.refundPayment({ reference: "order-1", amount: 250050 }),
        ProviderError,
      );
    });

    test("rejects forged webhooks", async () => {
      const p = all[name];
      await p.createPayment(order({ reference: "r1" }));
      await mock.completePayment("r1");
      const { body, headers } = received[0];
      const key = {
        paystack: "x-paystack-signature",
        flutterwave: "verif-hash",
        monnify: "monnify-signature",
      }[name];
      assert.throws(() => p.parseWebhook(body, {}), WebhookSignatureError);
      assert.throws(
        () => p.parseWebhook(body, { ...headers, [key]: "nope" }),
        WebhookSignatureError,
      );
      assert.throws(() => p.parseWebhook(JSON.parse(body), headers), ValidationError);
      if (name !== "flutterwave") {
        assert.throws(
          () => p.parseWebhook(body.toString().replace("r1", "r2"), headers),
          WebhookSignatureError,
        );
      }
    });

    test("transfers", async () => {
      const p = all[name];
      const account = { accountNumber: "0123456789", bankCode: "058" };
      assert.ok((await p.listBanks()).some((b) => b.code === "058"));
      const { accountName } = await p.resolveAccount(account);
      const input = {
        ...account,
        accountName,
        amount: 100010,
        currency: "NGN",
        reference: "payout-0000000001",
      };
      const t = await p.createTransfer(input);
      assert.equal(t.status, "pending");
      assert.equal(t.amount, 100010);
      assert.equal((await p.getBalance()).available, 100_000_000 - 100010);
      await assert.rejects(p.createTransfer(input), /[Dd]uplicate/);
      await mock.completeTransfer("payout-0000000001", "failed");
      assert.equal((await p.getTransfer("payout-0000000001")).status, "failed");
      const event = p.parseWebhook(received[0].body, received[0].headers);
      assert.equal(event.type, "transfer.failed");
      assert.equal(event.transfer.reference, "payout-0000000001");
      await assert.rejects(p.getTransfer("missing"), ProviderError);
    });

    test("retries reads but never writes", async () => {
      const p = all[name];
      mock.failNext(name, 1);
      await assert.rejects(
        p.createPayment(order({ reference: "w1" })),
        (e) => e.status === 503 && e.outcomeUnknown,
      );
      await p.createPayment(order({ reference: "w1" }));
      await mock.completePayment("w1");
      mock.failNext(name, 2);
      assert.equal((await p.verifyPayment("w1")).status, "succeeded");
    });

    test("reports declined payments and wrong keys", async () => {
      const p = all[name];
      await p.createPayment(order({ reference: "d1" }));
      await mock.completePayment("d1", "failed");
      const payment = await p.verifyPayment("d1");
      assert.equal(payment.status, "failed");
      assert.throws(
        () => assertPaid(payment, { reference: "d1", amount: 250050, currency: "NGN" }),
        PaymentMismatchError,
      );
      const Klass = p.constructor;
      const wrong = new Klass({
        ...MOCK_CREDENTIALS[name],
        secretKey: "wrong",
        baseUrl: mock.baseUrl(name),
      });
      await assert.rejects(wrong.createPayment(order()), (e) => e.status === 401);
    });
  });
}

test("a payment link nobody opened", async () => {
  for (const p of Object.values(all)) await p.createPayment(order({ reference: `new-${p.name}` }));
  assert.equal((await all.paystack.verifyPayment("new-paystack")).status, "abandoned");
  assert.equal((await all.monnify.verifyPayment("new-monnify")).status, "pending");
  await assert.rejects(all.flutterwave.verifyPayment("new-flutterwave"), (e) => e.status === 404);
});

test("money never drifts", () => {
  assert.equal(toMinor("19.99"), 1999);
  assert.equal(toMinor(1.1), 110);
  assert.equal(toMinor("0.070"), 7);
  assert.equal(toMajor(250050), 2500.5);
  for (const bad of ["1.005", "abc", "1,000", "", "1e5", NaN])
    assert.throws(() => toMinor(bad), ValidationError);
  for (let i = 1; i < 200000; i += 7) assert.equal(toMinor(toMajor(i)), i);
});

test("bad input is refused before any request", async () => {
  const p = new Paystack({ secretKey: "x", fetch: () => assert.fail("sent a request") });
  for (const bad of [
    { amount: 10.5 },
    { amount: 0 },
    { amount: -1 },
    { amount: "100" },
    { currency: "naira" },
    { currency: "XOF", amount: 150 },
    { customer: {} },
    { reference: "a/../b" },
  ]) {
    await assert.rejects(p.createPayment(order(bad)), ValidationError);
  }
  await assert.rejects(p.verifyPayment("../balance"), ValidationError);
  assert.throws(() => new Paystack({ secretKey: "" }), ValidationError);
});

test("assertPaid catches underpayment, wrong currency and swapped references", () => {
  const payment = { status: "succeeded", amount: 100, currency: "NGN", reference: "a" };
  const expected = { amount: 100, currency: "NGN", reference: "a" };
  assertPaid(payment, expected);
  for (const change of [
    { amount: 99 },
    { currency: "KES" },
    { reference: "b" },
    { status: "partially_paid" },
    { amount: undefined },
  ]) {
    assert.throws(() => assertPaid({ ...payment, ...change }, expected), PaymentMismatchError);
  }
});

test("Monnify underpayment is not reported as paid", () => {
  const body = JSON.stringify({
    eventType: "SUCCESSFUL_TRANSACTION",
    eventData: {
      paymentReference: "a",
      transactionReference: "t",
      amountPaid: "10.00",
      paymentStatus: "PARTIALLY_PAID",
      currency: "NGN",
    },
  });
  const sig = createHmac("sha512", MOCK_CREDENTIALS.monnify.secretKey).update(body).digest("hex");
  const event = all.monnify.parseWebhook(body, { "Monnify-Signature": sig });
  assert.equal(event.type, "unknown");
  assert.equal(event.payment.status, "partially_paid");
});

test("Flutterwave HMAC signatures are preferred when present", () => {
  const body = JSON.stringify({
    event: "charge.completed",
    data: { id: 1, tx_ref: "a", amount: 10, currency: "NGN", status: "successful" },
  });
  const secret = MOCK_CREDENTIALS.flutterwave.webhookSecret;
  const sig = createHmac("sha256", secret).update(body).digest("base64");
  assert.equal(
    all.flutterwave.parseWebhook(body, { "flutterwave-signature": sig }).type,
    "payment.succeeded",
  );
  assert.throws(
    () =>
      all.flutterwave.parseWebhook(body, { "flutterwave-signature": "bad", "verif-hash": secret }),
    WebhookSignatureError,
  );
});

test("fallback moves on for outages only", async () => {
  mock.failNext("paystack", 1);
  const made = await createPaymentWithFallback(
    [all.paystack, all.monnify],
    order({ reference: "f1" }),
  );
  assert.equal(made.provider, "monnify");
  mock.failNext("paystack", 1, 400);
  await assert.rejects(
    createPaymentWithFallback([all.paystack, all.monnify], order({ reference: "f2" })),
    (e) => e.status === 400,
  );
});

test("timeouts and HTML error pages", async () => {
  const slow = new Paystack({
    secretKey: "x",
    timeoutMs: 30,
    retries: 0,
    fetch: (_u, { signal }) =>
      new Promise((_r, reject) => {
        const keepAlive = setTimeout(() => {}, 1000);
        signal.addEventListener("abort", () => {
          clearTimeout(keepAlive);
          reject(signal.reason);
        });
      }),
  });
  await assert.rejects(
    slow.verifyPayment("a"),
    (e) => e instanceof NetworkError && /30ms/.test(e.message) && e.outcomeUnknown,
  );
  const html = new Paystack({
    secretKey: "x",
    retries: 0,
    fetch: async () => new Response("<h1>Bad gateway</h1>", { status: 200 }),
  });
  await assert.rejects(
    html.verifyPayment("a"),
    (e) => e instanceof ProviderError && e.status === 502,
  );
});

test("Monnify shares one login and renews a rejected token", async () => {
  let logins = 0,
    rejectOnce = true;
  const m = new Monnify({
    ...MOCK_CREDENTIALS.monnify,
    baseUrl: mock.baseUrl("monnify"),
    fetch: async (url, init) => {
      if (String(url).includes("/auth/login")) logins++;
      else if (rejectOnce && logins === 1) {
        rejectOnce = false;
        return Response.json({ responseMessage: "expired" }, { status: 401 });
      }
      return fetch(url, init);
    },
  });
  await m.listBanks();
  assert.equal(logins, 2);
  await Promise.all([m.listBanks(), m.listBanks()]);
  assert.equal(logins, 2);
});

test("works with require()", () => {
  const cjs = createRequire(import.meta.url)("cowriekit");
  assert.equal(typeof cjs.Paystack, "function");
});

test("generated references suit every provider's rules", async () => {
  for (const p of Object.values(all)) {
    const { reference } = await p.createPayment(order());
    assert.match(reference, /^[a-z0-9-]{16,50}$/);
  }
});

test("provider-specific limits are checked before sending", async () => {
  const none = { fetch: () => assert.fail("sent a request") };
  const paystack = new Paystack({ ...MOCK_CREDENTIALS.paystack, ...none });
  const monnify = new Monnify({ ...MOCK_CREDENTIALS.monnify, ...none });
  await assert.rejects(paystack.createPayment(order({ reference: "a_b" })), /underscore/);
  const out = {
    accountNumber: "0123456789",
    bankCode: "058",
    accountName: "Ada",
    amount: 5000,
    currency: "NGN",
  };
  await assert.rejects(paystack.createTransfer({ ...out, reference: "short" }), ValidationError);
  await assert.rejects(
    paystack.createTransfer({ ...out, reference: "UPPERCASE-0000000000" }),
    ValidationError,
  );
  await assert.rejects(monnify.createPayment(order({ amount: 1999 })), /20\.00/);
  await assert.rejects(monnify.refundPayment({ reference: "a", reason: "x".repeat(65) }), /64/);
  await assert.rejects(monnify.getBalance("USD"), ValidationError);
});
