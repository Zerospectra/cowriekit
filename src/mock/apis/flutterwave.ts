import type { Json } from "../../http.js";
import {
  ACCOUNT_NAME,
  type ApiRequest,
  BANKS,
  checkAccount,
  HttpProblem,
  type MockPayment,
  type MockTransfer,
  type Reply,
  type Store,
  toHundredths,
} from "../store.js";

export function flutterwavePayment(p: MockPayment): Json {
  return {
    id: p.id,
    tx_ref: p.reference,
    flw_ref: `FLW-MOCK-${p.id}`,
    amount: p.amount / 100,
    charged_amount: p.amount / 100,
    currency: p.currency,
    app_fee: Math.round(p.amount * 0.014) / 100,
    status: p.status === "success" ? "successful" : "failed",
    payment_type: "card",
    created_at: p.paidAt ?? p.createdAt,
    customer: { email: p.email, name: p.name },
    meta: p.metadata,
  };
}

export function flutterwaveTransfer(t: MockTransfer): Json {
  return {
    id: t.id,
    reference: t.reference,
    account_number: t.accountNumber,
    bank_code: t.bankCode,
    amount: t.amount / 100,
    currency: t.currency,
    status: { pending: "NEW", success: "SUCCESSFUL", failed: "FAILED" }[t.status],
    created_at: t.createdAt,
  };
}

const ok = (data: unknown): Reply => ({
  status: 200,
  body: { status: "success", message: "ok", data },
});

/** No transaction exists until the customer tries to pay. */
const attempted = (p: MockPayment | undefined): MockPayment => {
  if (!p || p.status === "pending" || p.status === "abandoned") {
    throw new HttpProblem(404, "No transaction was found for this id or reference");
  }
  return p;
};

export function flutterwaveApi(req: ApiRequest, store: Store, secretKey: string): Reply {
  if (req.authorization !== `Bearer ${secretKey}`) {
    throw new HttpProblem(401, "Invalid authorization key");
  }
  const { body, query } = req;
  // Clients differ on whether /v3 is part of the base URL or of each path.
  const route = `${req.method} ${req.path.replace(/^\/+v3(?=\/)/, "")}`;
  let match: RegExpExecArray | null;

  switch (route) {
    case "POST /payments": {
      if (!body.redirect_url) throw new HttpProblem(400, "redirect_url is required");
      const p = store.addPayment("flutterwave", {
        reference: body.tx_ref,
        amount: toHundredths(body.amount),
        currency: body.currency ?? "NGN",
        email: body.customer?.email,
        name: body.customer?.name,
        redirectUrl: body.redirect_url,
        metadata: body.meta ?? {},
      });
      return ok({ link: store.checkoutUrl(p) });
    }
    case "GET /transactions/verify_by_reference":
      return ok(
        flutterwavePayment(
          attempted(store.payment("flutterwave", { reference: query.get("tx_ref") ?? "" })),
        ),
      );
    case "POST /accounts/resolve": {
      const account = checkAccount(body.account_number, body.account_bank);
      return ok({ account_number: account, account_name: ACCOUNT_NAME });
    }
    case "POST /transfers":
      return ok(
        flutterwaveTransfer(
          store.addTransfer("flutterwave", {
            reference: body.reference,
            amount: toHundredths(body.amount),
            currency: body.currency ?? "NGN",
            accountNumber: body.account_number,
            bankCode: body.account_bank,
          }),
        ),
      );
    case "GET /transfers": {
      const reference = query.get("reference");
      return ok(
        store.transfers
          .filter((t) => t.provider === "flutterwave" && (!reference || t.reference === reference))
          .map(flutterwaveTransfer),
      );
    }
  }

  match = /^GET \/transactions\/(\d+)\/verify$/.exec(route);
  if (match) {
    return ok(
      flutterwavePayment(attempted(store.payment("flutterwave", { id: Number(match[1]) }))),
    );
  }
  match = /^POST \/transactions\/(\d+)\/refund$/.exec(route);
  if (match) {
    const r = store.addRefund(
      store.payment("flutterwave", { id: Number(match[1]) }),
      body.amount == null ? undefined : toHundredths(body.amount),
    );
    return ok({
      id: r.id,
      tx_id: r.payment.id,
      amount_refunded: r.amount / 100,
      status: "completed",
    });
  }
  match = /^GET \/transfers\/(\d+)$/.exec(route);
  if (match) {
    const t = store.transfer("flutterwave", { id: Number(match[1]) });
    if (!t) throw new HttpProblem(404, "Transfer not found");
    return ok(flutterwaveTransfer(t));
  }
  match = /^GET \/balances\/([A-Z]{3})$/.exec(route);
  if (match) {
    const balance = store.balance("flutterwave", match[1]!) / 100;
    return ok({ currency: match[1], available_balance: balance, ledger_balance: balance });
  }
  if (/^GET \/banks\/[A-Z]{2}$/.test(route)) return ok(BANKS);
  throw new HttpProblem(404, `The mock does not implement ${route} for Flutterwave`);
}
