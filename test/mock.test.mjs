import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { createServer } from "node:http";
import { after, before, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { Flutterwave, Monnify, Paystack, ValidationError } from "cowriekit";
import { MOCK_CREDENTIALS, startMockServer } from "cowriekit/mock";

let mock,
  paystack,
  monnify,
  flutterwave,
  answers = [];
const hits = [];
const app = createServer(async (req, res) => {
  for await (const _ of req);
  hits.push(req.url);
  res.writeHead(answers.shift() ?? 200).end();
});
const order = (reference, extra) => ({
  reference,
  amount: 500000,
  currency: "NGN",
  customer: { email: "a@b.co" },
  redirectUrl: "http://localhost/x",
  ...extra,
});

before(async () => {
  await new Promise((r) => app.listen(0, "127.0.0.1", r));
  mock = await startMockServer({
    webhookUrl: `http://127.0.0.1:${app.address().port}/{provider}`,
    webhookRetries: 2,
    webhookRetryDelayMs: 1,
  });
  paystack = new Paystack({ ...MOCK_CREDENTIALS.paystack, baseUrl: mock.baseUrl("paystack") });
  monnify = new Monnify({ ...MOCK_CREDENTIALS.monnify, baseUrl: mock.baseUrl("monnify") });
  flutterwave = new Flutterwave({
    ...MOCK_CREDENTIALS.flutterwave,
    baseUrl: mock.baseUrl("flutterwave"),
  });
});
after(async () => {
  await mock.close();
  app.close();
});
beforeEach(() => {
  mock.reset();
  hits.length = 0;
  answers = [];
});

const api = (path, init) => fetch(mock.url + path, init);
const control = (action, body) =>
  api(`/__mock/${action}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

test("escapes input and hides checkout tokens", async () => {
  const { checkoutUrl } = await paystack.createPayment(
    order("x1", { customer: { email: "<b>@x.com" } }),
  );
  assert.ok(!(await (await fetch(checkoutUrl)).text()).includes("<b>"));
  const state = await (await api("/__mock/state")).json();
  assert.equal(state.payments.length, 1);
  assert.equal(state.payments[0].token, undefined);
});

test("control API refuses form posts and bad values", async () => {
  assert.equal(
    (await api("/__mock/reset", { method: "POST", body: new URLSearchParams("a=b") })).status,
    415,
  );
  assert.equal((await control("complete", { reference: "none" })).status, 404);
  assert.equal((await control("fail-next", { provider: "stripe" })).status, 400);
  assert.equal((await control("fail-next", { provider: "paystack", status: 200 })).status, 400);
  assert.equal((await control("nope", {})).status, 404);
  await paystack.createPayment(order("o1"));
  assert.equal((await control("complete", { reference: "o1", outcome: "maybe" })).status, 400);
});

test("survives malformed requests", async () => {
  assert.equal((await api("/paystack/%E0%A4%A")).status, 400);
  assert.equal((await api("/nope")).status, 404);
  assert.equal((await api("/")).status, 200);
  const big = await api("/paystack/refund", { method: "POST", body: "x".repeat(1_100_000) });
  assert.equal(big.status, 413);
  assert.equal((await api("/paystack/bank")).status, 401);
});

test("retries webhooks until the app accepts, and can send one again", async () => {
  await paystack.createPayment(order("o1"));
  answers = [500, 500, 200];
  assert.deepEqual(
    (await mock.completePayment("o1")).map((d) => d.status),
    [500, 500, 200],
  );
  assert.equal((await mock.resendWebhook("o1")).length, 1);
  assert.equal(hits.length, 4);
  await assert.rejects(mock.resendWebhook("none"), /no payment or transfer/);
  await assert.rejects(mock.completePayment("o1"), /already success/);
});

test("declined cards: only Flutterwave sends a webhook", async () => {
  for (const p of [paystack, monnify, flutterwave]) {
    await p.createPayment(order(`d-${p.name}`));
    await mock.completePayment(`d-${p.name}`, "failed");
  }
  assert.deepEqual(hits, ["/flutterwave"]);
});

test("Monnify underpayment", async () => {
  await monnify.createPayment(order("u1"));
  await mock.completePayment("u1", "underpaid");
  const p = await monnify.verifyPayment("u1");
  assert.deepEqual([p.status, p.amount], ["partially_paid", 250000]);
  await paystack.createPayment(order("u2"));
  await assert.rejects(mock.completePayment("u2", "underpaid"), /only Monnify/);
});

test("transfers cannot exceed the balance; failed ones are returned", async () => {
  const send = (reference, amount) =>
    paystack.createTransfer({
      reference,
      amount,
      currency: "NGN",
      accountNumber: "0123456789",
      bankCode: "044",
      accountName: "A",
    });
  await send("payout-0000000001", 99_000_000);
  await assert.rejects(send("payout-0000000002", 2_000_000), /balance/);
  await mock.completeTransfer("payout-0000000001", "failed");
  assert.equal((await paystack.getBalance()).available, 100_000_000);
});

test("accepts your own test keys and refuses live ones", async () => {
  const own = await startMockServer({ credentials: { paystack: { secretKey: "sk_test_mine" } } });
  const p = new Paystack({ secretKey: "sk_test_mine", baseUrl: own.baseUrl("paystack") });
  assert.equal((await p.listBanks()).length, 4);
  await own.close();
  for (const credentials of [
    { paystack: { secretKey: "sk_live_x" } },
    { flutterwave: { secretKey: "FLWSECK-x-X" } },
    { monnify: { apiKey: "MK_PROD_x" } },
  ]) {
    await assert.rejects(startMockServer({ credentials }), ValidationError);
  }
  await assert.rejects(startMockServer({ webhookUrl: "file:///etc/passwd" }), ValidationError);
});

test("command line", async () => {
  const cli = fileURLToPath(new URL("../dist/esm/cli.js", import.meta.url));
  const run = (...args) => promisify(execFile)(process.execPath, [cli, ...args]).catch((e) => e);
  assert.match((await run("--help")).stdout, /cowriekit mock/);
  assert.match((await run("nope")).stderr, /Unknown command/);
  assert.match((await run("mock", "--port", "abc")).stderr, /whole number/);
  await paystack.createPayment(order("cli-1"));
  const at = ["--server", mock.url];
  assert.match((await run("complete", "cli-1", ...at)).stdout, /charge\.success/);
  assert.match((await run("resend", "cli-1", ...at)).stdout, /charge\.success/);
  assert.equal((await run("complete", "none", ...at)).code, 1);

  const child = spawn(process.execPath, [cli, "mock", "--port", "0", "--env"], {
    env: { ...process.env, PAYSTACK_SECRET_KEY: "sk_test_private" },
  });
  let output = "";
  for await (const chunk of child.stdout) {
    output += chunk;
    if (output.includes("Webhooks:")) break;
  }
  child.kill();
  assert.match(output, /Dashboard: http/);
  assert.ok(!output.includes("sk_test_private"));
});
