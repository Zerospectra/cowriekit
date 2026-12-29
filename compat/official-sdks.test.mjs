// The providers' own SDKs must work against the mock without changes.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, before, test } from "node:test";
import { MOCK_CREDENTIALS, startMockServer } from "../dist/esm/mock/index.js";

const require = createRequire(import.meta.url);
let mock;
before(async () => {
  mock = await startMockServer();
});
after(() => mock.close());

test("flutterwave-node-v3", async () => {
  const Flutterwave = require("flutterwave-node-v3");
  const secret = MOCK_CREDENTIALS.flutterwave.secretKey;
  const flw = new Flutterwave("FLWPUBK_TEST-cowriekit", secret, `${mock.baseUrl("flutterwave")}/`);
  // This SDK has no hosted-checkout method, so create the payment directly.
  const made = await (
    await fetch(`${mock.baseUrl("flutterwave")}/v3/payments`, {
      method: "POST",
      headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" },
      body: JSON.stringify({
        tx_ref: "f1",
        amount: 2500.5,
        currency: "NGN",
        redirect_url: "http://localhost/x",
        customer: { email: "a@b.co" },
      }),
    })
  ).json();
  assert.equal(made.status, "success");
  await mock.completePayment("f1");
  const byRef = await flw.Transaction.verify_by_tx({ tx_ref: "f1" });
  assert.deepEqual([byRef.data.status, byRef.data.amount], ["successful", 2500.5]);
  assert.equal((await flw.Transaction.verify({ id: String(byRef.data.id) })).data.tx_ref, "f1");
  assert.equal(
    (await flw.Transaction.refund({ id: String(byRef.data.id), amount: "100" })).data
      .amount_refunded,
    100,
  );
  assert.ok((await flw.Bank.country({ country: "NG" })).data.length > 0);
  assert.equal(
    (await flw.Misc.verify_Account({ account_number: "0690000032", account_bank: "044" })).data
      .account_name,
    "TEST ACCOUNT",
  );
  const t = await flw.Transfer.initiate({
    account_bank: "044",
    account_number: "0690000040",
    amount: 5500,
    narration: "Test",
    currency: "NGN",
    reference: "ft1",
    debit_currency: "NGN",
  });
  assert.equal(t.data.status, "NEW");
  await mock.completeTransfer("ft1");
  assert.equal(
    (await flw.Transfer.get_a_transfer({ id: String(t.data.id) })).data.status,
    "SUCCESSFUL",
  );
});

test("monnify-nodejs-lib", async () => {
  const keys = MOCK_CREDENTIALS.monnify;
  Object.assign(process.env, {
    MONNIFY_ENV: "SANDBOX",
    MONNIFY_APIKEY: keys.apiKey,
    MONNIFY_SECRET: keys.secretKey,
  });
  const { Transaction, TransactionRefund, Disbursement, Verification } = await import(
    "monnify-nodejs-lib"
  );
  const at = (Class) => Object.assign(new Class(), { baseUrl: mock.baseUrl("monnify") });
  const tx = at(Transaction);
  const [status, token] = await tx.getToken();
  assert.equal(status, 200);
  const [, made] = await tx.initTransaction(token, {
    customerName: "Ada Obi",
    customerEmail: "a@b.co",
    amount: 2500.5,
    paymentDescription: "Test",
    paymentReference: "m1",
    contractCode: keys.contractCode,
    metaData: { orderId: "42" },
  });
  assert.match(made.responseBody.checkoutUrl, /checkout/);
  await mock.completePayment("m1");
  const [, paid] = await tx.getTransactionStatusv2(token, {
    transactionReference: made.responseBody.transactionReference,
  });
  assert.deepEqual(
    [paid.responseBody.paymentStatus, paid.responseBody.amountPaid],
    ["PAID", "2500.50"],
  );
  const [refunded] = await at(TransactionRefund).initiateRefund(token, {
    transactionReference: made.responseBody.transactionReference,
    refundReference: "mr1",
    refundAmount: 100,
    refundReason: "Test",
    customerNote: "Test",
  });
  assert.equal(refunded, 200);
  const out = at(Disbursement);
  const [sent] = await out.initiateSingleTransfer(token, {
    narration: "Test",
    destinationAccountNumber: "0123456789",
    destinationAccountName: "Ada",
    amount: 200,
    destinationBankCode: "058",
    reference: "mt1",
    sourceAccountNumber: "0000000001",
  });
  assert.equal(sent, 200);
  const [, account] = await at(Verification).get(
    "/api/v1/disbursements/account/validate?accountNumber=0123456789&bankCode=058",
    token,
  );
  assert.equal(account.responseBody.accountName, "TEST ACCOUNT");
});
