// Every request that cowriekit sends must exist in the provider's OpenAPI file,
// with known fields, all required fields and allowed values. Set PAYSTACK_OPENAPI
// to dist/paystack.yaml from github.com/PaystackOSS/openapi. Monnify's file comes
// with @monnify/mcp-server.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parse } from "yaml";
import { Monnify, Paystack } from "../dist/esm/index.js";
import { MOCK_CREDENTIALS, startMockServer } from "../dist/esm/mock/index.js";

async function record(Provider, name) {
  const mock = await startMockServer();
  const calls = [];
  const base = mock.baseUrl(name);
  const provider = new Provider({
    ...MOCK_CREDENTIALS[name],
    baseUrl: base,
    async fetch(url, init) {
      const response = await fetch(url, init);
      calls.push({
        method: init.method.toLowerCase(),
        path: String(url).slice(base.length).split("?")[0],
        query: [...new URL(url).searchParams.keys()],
        body: init.body && JSON.parse(init.body),
        status: response.status,
        reply: await response.clone().json(),
      });
      return response;
    },
  });
  const account = { accountNumber: "0123456789", bankCode: "058" };
  await provider.createPayment({
    reference: "order-1",
    amount: 500000,
    currency: "NGN",
    customer: { email: "a@b.co", name: "Ada" },
    redirectUrl: "http://localhost/x",
    description: "Test",
    metadata: { a: 1 },
  });
  await mock.completePayment("order-1");
  await provider.verifyPayment("order-1");
  await provider.refundPayment({ reference: "order-1", amount: 5000, reason: "Test" });
  await provider.listBanks();
  await provider.resolveAccount(account);
  await provider.createTransfer({
    ...account,
    accountName: "Ada",
    amount: 5000,
    currency: "NGN",
    reference: "payout-0000000001",
    reason: "Test",
  });
  await provider.getTransfer("payout-0000000001");
  await provider.getBalance();
  await mock.close();
  return calls;
}

function checker(spec) {
  const at = (ref) =>
    ref
      .slice(2)
      .split("/")
      .reduce((o, k) => o[k.replaceAll("~1", "/")], spec);
  const deref = (o) => (o?.$ref ? deref(at(o.$ref)) : o);
  const flat = (schema) => {
    const s = deref(schema) ?? {};
    return (s.allOf ?? []).map(flat).reduce(
      (a, b) => ({
        properties: { ...a.properties, ...b.properties },
        required: [...a.required, ...b.required],
      }),
      { properties: s.properties ?? {}, required: s.required ?? [] },
    );
  };
  return (call) => {
    const label = `${call.method.toUpperCase()} ${call.path}`;
    const entry = Object.entries(spec.paths).find(
      ([p, ops]) =>
        ops[call.method] &&
        (p === call.path || new RegExp(`^${p.replace(/\{[^}]+\}/g, "[^/]+")}$`).test(call.path)),
    );
    assert.ok(entry, `${label} is not in the spec`);
    const op = entry[1][call.method];
    const params = [...(op.parameters ?? []), ...(entry[1].parameters ?? [])]
      .map(deref)
      .filter((p) => p.in === "query")
      .map((p) => p.name);
    for (const q of call.query)
      assert.ok(params.includes(q), `${label}: unknown query parameter ${q}`);
    if (call.body) {
      const { properties, required } = flat(
        deref(op.requestBody).content["application/json"].schema,
      );
      for (const r of required) assert.ok(call.body[r] !== undefined, `${label}: missing ${r}`);
      for (const [k, v] of Object.entries(call.body)) {
        // Monnify's spec says "metadata"; its SDK, and its replies, say "metaData".
        assert.ok(properties[k] || k === "metaData", `${label}: unknown field ${k}`);
        const values = deref(properties[k])?.enum;
        if (values) assert.ok(values.includes(v), `${label}: ${k} cannot be ${v}`);
      }
    }
    // The mock may leave fields out, but must not invent any.
    const ok = Object.entries(op.responses).find(([code]) => code.startsWith("2"));
    let shape = flat(deref(ok[1]).content["application/json"].schema).properties;
    shape = deref(shape.data ?? shape.responseBody);
    let data = call.reply.data ?? call.reply.responseBody;
    if (Array.isArray(data)) {
      data = data[0];
      shape = deref(shape.items);
    }
    const known = Object.keys(flat(shape).properties);
    return Object.keys(data)
      .filter((k) => !known.includes(k))
      .map((k) => `${label}: ${k}`);
  };
}

test("Paystack", {
  skip: !process.env.PAYSTACK_OPENAPI && "PAYSTACK_OPENAPI is not set",
}, async () => {
  const check = checker(parse(readFileSync(process.env.PAYSTACK_OPENAPI, "utf8")));
  const calls = await record(Paystack, "paystack");
  assert.equal(calls.length, 9);
  assert.deepEqual(calls.flatMap(check), []);
});

test("Monnify", async () => {
  const file = new URL("node_modules/@monnify/mcp-server/openapi/monnify.yaml", import.meta.url);
  const check = checker(parse(readFileSync(file, "utf8")));
  const calls = (await record(Monnify, "monnify")).filter((c) => !c.path.endsWith("/auth/login"));
  assert.deepEqual(calls.flatMap(check), []);
});
