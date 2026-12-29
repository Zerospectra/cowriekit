// Responses below follow samples published by the providers, not our mock:
// Flutterwave's flutterwave-node-v3 docs, Monnify's OpenAPI file and Paystack's
// OpenAPI file. They catch mistakes that the SDK and the mock have in common.
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import { Flutterwave, Monnify, Paystack } from "cowriekit";

const reply = (body) => async () => Response.json(body);

test("Flutterwave: verified transaction", async () => {
  const flw = new Flutterwave({
    secretKey: "x",
    fetch: reply({
      status: "success",
      message: "Transaction fetched successfully",
      data: {
        id: 288200108,
        tx_ref: "LiveCardTest",
        flw_ref: "YemiDesola/FLW275407301",
        amount: 100,
        currency: "NGN",
        charged_amount: 100,
        app_fee: 1.4,
        merchant_fee: 0,
        status: "successful",
        payment_type: "card",
        created_at: "2020-07-15T14:31:16.000Z",
        meta: null,
        amount_settled: 98.6,
        customer: { id: 216519823, name: "Yemi Desola", email: "user@gmail.com" },
      },
    }),
  });
  const p = await flw.verifyPayment("LiveCardTest");
  assert.deepEqual(
    [p.status, p.amount, p.fee, p.providerReference, p.customer.name],
    ["succeeded", 10000, 140, "288200108", "Yemi Desola"],
  );
});

test("Flutterwave: queued transfer and balance", async () => {
  const transfer = {
    id: 396432,
    account_number: "0690000040",
    bank_code: "044",
    full_name: "Alexis Sanchez",
    currency: "NGN",
    debit_currency: "NGN",
    amount: 5500,
    fee: 26.875,
    status: "NEW",
    reference: "akhlm-1",
  };
  const flw = new Flutterwave({
    secretKey: "x",
    fetch: async (url) =>
      Response.json(
        String(url).includes("/balances/")
          ? {
              status: "success",
              data: { currency: "NGN", available_balance: 2367840, ledger_balance: 253125.82 },
            }
          : {
              status: "success",
              message: "Transfers fetched",
              data: [{ ...transfer, reference: "other", status: "SUCCESSFUL" }, transfer],
            },
      ),
  });
  const t = await flw.getTransfer("akhlm-1");
  assert.deepEqual([t.status, t.amount], ["pending", 550000]);
  await assert.rejects(flw.getTransfer("missing"), (e) => e.status === 404);
  assert.equal((await flw.getBalance()).available, 236784000);
});

test("Monnify: every documented transfer status", async () => {
  const expected = {
    SUCCESS: "succeeded",
    FAILED: "failed",
    REVERSED: "reversed",
    PENDING: "pending",
    PENDING_AUTHORIZATION: "pending",
    OTP_EMAIL_DISPATCH_FAILED: "pending",
    AWAITING_PROCESSING: "pending",
  };
  for (const [status, wanted] of Object.entries(expected)) {
    const m = new Monnify({
      apiKey: "a",
      secretKey: "b",
      contractCode: "c",
      fetch: async (url) =>
        Response.json({
          requestSuccessful: true,
          responseMessage: "success",
          responseCode: "0",
          responseBody: String(url).includes("login")
            ? { accessToken: "t", expiresIn: 3599 }
            : {
                amount: 200,
                reference: "referen00ce---1290034",
                currency: "NGN",
                fee: 35,
                status,
                transactionReference: "MFDS1",
              },
        }),
    });
    assert.equal((await m.getTransfer("referen00ce---1290034")).status, wanted);
  }
});

test("Monnify: amounts arrive as text", async () => {
  const m = new Monnify({
    apiKey: "a",
    secretKey: "b",
    contractCode: "c",
    fetch: async (url) =>
      Response.json({
        requestSuccessful: true,
        responseMessage: "success",
        responseCode: "0",
        responseBody: String(url).includes("login")
          ? { accessToken: "t", expiresIn: 3599 }
          : String(url).includes("balance")
            ? { availableBalance: "4919798101.36", ledgerBalance: "4919798101.36" }
            : {
                transactionReference: "MNFY|67|20220725111957|000283",
                paymentReference: "12-3",
                amountPaid: "100.00",
                totalPayable: "100.00",
                paidOn: "25/07/2022 11:20:20 AM",
                paymentStatus: "PAID",
                currency: "NGN",
                paymentMethod: "CARD",
              },
      }),
    sourceAccountNumber: "1",
  });
  const p = await m.verifyPayment("12-3");
  assert.deepEqual(
    [p.status, p.amount, p.providerReference],
    ["succeeded", 10000, "MNFY|67|20220725111957|000283"],
  );
  assert.equal((await m.getBalance()).available, 491979810136);
});

test("Paystack: verify, metadata as text, and unknown statuses", async () => {
  const data = {
    id: 4099260516,
    domain: "test",
    status: "success",
    reference: "re4lyvq3s3",
    amount: 40333,
    fees: 10283,
    channel: "card",
    currency: "NGN",
    paid_at: "2024-08-22T09:15:02.000Z",
    metadata: "",
    customer: { id: 1, email: "demo@test.com" },
    requested_amount: 30050,
  };
  const make = (extra) =>
    new Paystack({
      secretKey: "x",
      fetch: reply({
        status: true,
        message: "Verification successful",
        data: { ...data, ...extra },
      }),
    });
  const p = await make().verifyPayment("re4lyvq3s3");
  assert.deepEqual([p.status, p.amount, p.fee, p.metadata], ["succeeded", 40333, 10283, undefined]);
  assert.deepEqual(
    (await make({ metadata: '{"orderId":"7"}' }).verifyPayment("re4lyvq3s3")).metadata,
    { orderId: "7" },
  );
  assert.equal(
    (await make({ status: "something-new" }).verifyPayment("re4lyvq3s3")).status,
    "pending",
  );
});

test("two refunds of one payment are two different events", () => {
  const p = new Paystack({ secretKey: "k" });
  const parse = (amount) => {
    const body = JSON.stringify({
      event: "refund.processed",
      data: {
        status: "processed",
        transaction_reference: "order-1",
        refund_reference: null,
        amount,
        currency: "NGN",
      },
    });
    return p.parseWebhook(body, {
      "x-paystack-signature": createHmac("sha512", "k").update(body).digest("hex"),
    });
  };
  assert.equal(parse("100").idempotencyKey, parse("100").idempotencyKey);
  assert.notEqual(parse("100").idempotencyKey, parse("200").idempotencyKey);
  assert.deepEqual(
    [parse("100").refund.amount, parse("100").refund.paymentReference],
    [100, "order-1"],
  );
});
