import { randomBytes } from "node:crypto";
import type { Json } from "../../http.js";
import {
  ACCOUNT_NAME,
  type ApiRequest,
  BANKS,
  checkAccount,
  HttpProblem,
  type MockPayment,
  type MockRefund,
  type MockTransfer,
  type Reply,
  type Store,
} from "../store.js";

export function paystackPayment(p: MockPayment): Json {
  return {
    id: p.id,
    domain: "test",
    // Paystack reports a checkout nobody has paid as "abandoned".
    status: p.status === "pending" ? "abandoned" : p.status,
    reference: p.reference,
    amount: p.amount,
    requested_amount: p.amount,
    currency: p.currency,
    channel: "card",
    gateway_response: p.status === "success" ? "Successful" : "Declined",
    created_at: p.createdAt,
    paid_at: p.paidAt ?? null,
    fees: p.status === "success" ? Math.round(p.amount * 0.015) : null,
    customer: { email: p.email },
    metadata: p.metadata,
  };
}

export function paystackTransfer(t: MockTransfer): Json {
  return {
    id: t.id,
    domain: "test",
    reference: t.reference,
    transfer_code: t.code,
    amount: t.amount,
    currency: t.currency,
    status: t.status,
    createdAt: t.createdAt,
  };
}

function refund(r: MockRefund): Json {
  return {
    id: r.id,
    transaction: { id: r.payment.id, reference: r.payment.reference },
    amount: r.amount,
    currency: r.payment.currency,
    status: "pending",
  };
}

const ok = (data: unknown, status = 200): Reply => ({
  status,
  body: { status: true, message: "ok", data },
});

export function paystackApi(req: ApiRequest, store: Store, secretKey: string): Reply {
  if (req.authorization !== `Bearer ${secretKey}`) throw new HttpProblem(401, "Invalid key");
  const { body, query } = req;
  const route = `${req.method} ${req.path}`;
  let match: RegExpExecArray | null;

  switch (route) {
    case "POST /transaction/initialize": {
      const reference = body.reference ?? randomBytes(8).toString("hex");
      if (!/^[A-Za-z0-9.=-]+$/.test(String(reference))) {
        throw new HttpProblem(
          400,
          "Invalid transaction reference: use only -, ., = and alphanumerics",
        );
      }
      const p = store.addPayment("paystack", {
        reference: String(reference),
        amount: Number(body.amount),
        currency: body.currency ?? "NGN",
        email: body.email,
        redirectUrl: body.callback_url,
        metadata: typeof body.metadata === "string" ? parse(body.metadata) : (body.metadata ?? {}),
      });
      return ok({
        authorization_url: store.checkoutUrl(p),
        access_code: p.token,
        reference: p.reference,
      });
    }
    case "GET /transaction":
      return ok(store.payments.filter((p) => p.provider === "paystack").map(paystackPayment));
    case "POST /refund": {
      const wanted = String(body.transaction);
      const p =
        store.payment("paystack", { reference: wanted }) ??
        store.payment("paystack", { providerReference: wanted });
      return ok(refund(store.addRefund(p, body.amount == null ? undefined : Number(body.amount))));
    }
    case "GET /bank":
      return ok(BANKS);
    case "GET /bank/resolve": {
      const account = checkAccount(query.get("account_number"), query.get("bank_code"));
      return ok({ account_number: account, account_name: ACCOUNT_NAME });
    }
    case "POST /transferrecipient": {
      const accountNumber = checkAccount(body.account_number, body.bank_code);
      const code = `RCP_mock${store.nextId()}`;
      store.recipients.set(code, { accountNumber, bankCode: body.bank_code });
      return ok(
        { recipient_code: code, type: body.type, name: body.name, currency: body.currency },
        201,
      );
    }
    case "POST /transfer": {
      const recipient = store.recipients.get(body.recipient);
      if (!recipient) throw new HttpProblem(400, "Recipient not found");
      if (body.source !== "balance") throw new HttpProblem(400, 'source must be "balance"');
      if (!/^[a-z0-9_-]{16,}$/.test(String(body.reference))) {
        throw new HttpProblem(
          400,
          "Invalid transfer reference: 16+ lowercase alphanumerics, - or _",
        );
      }
      return ok(
        paystackTransfer(
          store.addTransfer("paystack", {
            reference: body.reference,
            amount: Number(body.amount),
            currency: body.currency ?? "NGN",
            ...recipient,
          }),
        ),
      );
    }
    case "GET /balance":
      return ok([{ currency: "NGN", balance: store.balance("paystack", "NGN") }]);
  }

  match = /^GET \/transaction\/verify\/(.+)$/.exec(route);
  if (match) {
    const p = store.payment("paystack", { reference: match[1]! });
    if (!p) throw new HttpProblem(400, "Transaction reference not found.");
    return ok(paystackPayment(p));
  }
  match = /^GET \/transaction\/(\d+)$/.exec(route);
  if (match) {
    const p = store.payment("paystack", { id: Number(match[1]) });
    if (!p) throw new HttpProblem(404, "Transaction not found");
    return ok(paystackPayment(p));
  }
  match = /^GET \/refund\/(\d+)$/.exec(route);
  if (match) {
    const r = store.refunds.find((x) => x.provider === "paystack" && x.id === Number(match![1]));
    if (!r) throw new HttpProblem(404, "Refund not found");
    return ok({
      ...refund(r),
      transaction: r.payment.id,
      transaction_reference: r.payment.reference,
      status: "processed",
    });
  }
  match = /^GET \/transfer\/verify\/(.+)$/.exec(route);
  if (match) {
    const t = store.transfer("paystack", { reference: match[1]! });
    if (!t) throw new HttpProblem(404, "Transfer not found");
    return ok(paystackTransfer(t));
  }
  throw new HttpProblem(404, `The mock does not implement ${route} for Paystack`);
}

function parse(text: string): Json {
  try {
    const value: unknown = JSON.parse(text);
    if (value !== null && typeof value === "object") return value as Json;
  } catch {
    // Reported below.
  }
  throw new HttpProblem(400, "Invalid metadata");
}
