import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { createServer, request as httpRequest } from "node:http";
import { test } from "node:test";
import { memoryStore, nodeWebhookHandler, Paystack, webhookHandler } from "cowriekit";

const provider = new Paystack({ secretKey: "k" });
const body = JSON.stringify({
  event: "charge.success",
  data: { id: 7, reference: "a", amount: 100, currency: "NGN", status: "success" },
});
const sign = (text) => createHmac("sha512", "k").update(text).digest("hex");
const request = (text = body, signature = sign(text)) =>
  new Request("http://x/hook", {
    method: "POST",
    body: text,
    headers: { "x-paystack-signature": signature },
  });

test("runs once per event and refuses forgeries", async () => {
  const events = [],
    errors = [];
  const handler = webhookHandler({
    provider,
    store: memoryStore(),
    onEvent: (e) => {
      events.push(e);
    },
    onError: (e) => errors.push(e),
  });
  assert.equal((await handler(request())).status, 200);
  assert.equal((await handler(request())).status, 200);
  assert.deepEqual(
    events.map((e) => e.type),
    ["payment.succeeded"],
  );
  assert.equal((await handler(request(body, "bad"))).status, 401);
  assert.equal((await handler(request("not json"))).status, 400);
  assert.equal((await handler(request("x".repeat(1_000_001)))).status, 413);
  assert.equal(events.length, 1);
  assert.equal(errors.length, 2);
});

test("a failed handler gets the event again; a parallel copy waits", async () => {
  let calls = 0,
    open;
  const gate = new Promise((r) => {
    open = r;
  });
  const handler = webhookHandler({
    provider,
    store: memoryStore(),
    onError() {},
    async onEvent() {
      if (++calls === 1) {
        await gate;
        throw new Error("database is down");
      }
    },
  });
  const first = handler(request());
  await new Promise((r) => setTimeout(r, 10));
  assert.equal((await handler(request())).status, 409);
  open();
  assert.equal((await first).status, 500);
  assert.equal((await handler(request())).status, 200);
  assert.equal((await handler(request())).status, 200);
  assert.equal(calls, 2);
});

test("an abandoned claim expires", async () => {
  const store = memoryStore({ claimMs: 20 });
  assert.equal(await store.begin("a"), "start");
  assert.equal(await store.begin("a"), "busy");
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(await store.begin("a"), "start");
});

test("the memory store forgets the oldest events first", async () => {
  const store = memoryStore({ keep: 2 });
  for (const key of ["a", "b", "c"]) {
    await store.begin(key);
    await store.finish(key);
  }
  assert.deepEqual(
    [await store.begin("c"), await store.begin("b"), await store.begin("a")],
    ["done", "done", "start"],
  );
});

test("node handler: raw, pre-buffered and already parsed bodies", async () => {
  const errors = [];
  let calls = 0,
    prepare = async () => {};
  const make = () =>
    nodeWebhookHandler({
      provider,
      store: memoryStore(),
      onEvent() {
        calls++;
      },
      onError: (e) => errors.push(e),
    });
  const server = createServer(async (req, res) => {
    await prepare(req);
    await make()(req, res);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const post = () =>
    fetch(`http://127.0.0.1:${server.address().port}`, {
      method: "POST",
      body,
      headers: { "x-paystack-signature": sign(body) },
    });
  const read = async (req) => {
    const c = [];
    for await (const x of req) c.push(x);
    return Buffer.concat(c);
  };
  assert.equal((await post()).status, 200);
  const { status } = await new Promise((resolve, reject) => {
    const req = httpRequest(
      { port: server.address().port, host: "127.0.0.1", method: "POST" },
      (res) => {
        res.resume();
        resolve({ status: res.statusCode });
      },
    );
    req.on("error", reject);
    req.write("x".repeat(1_000_001)); // Never ends: the answer must not wait for it.
  });
  assert.equal(status, 413);
  prepare = async (req) => {
    req.body = await read(req);
  }; // express.raw()
  assert.equal((await post()).status, 200);
  prepare = async (req) => {
    req.body = JSON.parse(await read(req));
  }; // express.json()
  assert.equal((await post()).status, 500);
  assert.match(errors[0].message, /before express\.json/);
  assert.equal(calls, 2);
  server.close();
  server.closeAllConnections();
});
