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
  toHundredths,
} from "../store.js";

const PAYMENT_STATUS = {
  pending: "PENDING",
  success: "PAID",
  failed: "FAILED",
  abandoned: "ABANDONED",
  underpaid: "PARTIALLY_PAID",
};

export function monnifyPayment(p: MockPayment): Json {
  return {
    transactionReference: p.providerReference,
    paymentReference: p.reference,
    amountPaid: (p.amountPaid / 100).toFixed(2),
    totalPayable: (p.amount / 100).toFixed(2),
    paymentStatus: PAYMENT_STATUS[p.status],
    paidOn: p.paidAt ?? null,
    currency: p.currency,
    paymentMethod: p.status === "underpaid" ? "ACCOUNT_TRANSFER" : "CARD",
    customer: { email: p.email, name: p.name },
    metaData: p.metadata,
  };
}

export function monnifyTransfer(t: MockTransfer): Json {
  return {
    reference: t.reference,
    transactionReference: t.code,
    amount: t.amount / 100,
    currency: t.currency,
    destinationAccountNumber: t.accountNumber,
    destinationBankCode: t.bankCode,
    status: { pending: "PENDING", success: "SUCCESS", failed: "FAILED" }[t.status],
  };
}

const refund = (r: MockRefund): Json => ({
  refundReference: r.reference,
  transactionReference: r.payment.providerReference,
  refundAmount: r.amount / 100,
  refundType: r.amount === r.payment.amountPaid ? "FULL_REFUND" : "PARTIAL_REFUND",
  refundStatus: "COMPLETED",
});

const ok = (responseBody: unknown): Reply => ({
  status: 200,
  body: { requestSuccessful: true, responseMessage: "success", responseCode: "0", responseBody },
});

const TOKEN = randomBytes(16).toString("hex");

export function monnifyApi(
  req: ApiRequest,
  store: Store,
  keys: { apiKey: string; secretKey: string; contractCode: string },
): Reply {
  const { body, query } = req;
  const route = `${req.method} ${req.path}`;
  if (route === "POST /api/v1/auth/login") {
    const expected = Buffer.from(`${keys.apiKey}:${keys.secretKey}`).toString("base64");
    if (req.authorization !== `Basic ${expected}`)
      throw new HttpProblem(401, "Invalid credentials");
    return ok({ accessToken: TOKEN, expiresIn: 3599 });
  }
  if (req.authorization !== `Bearer ${TOKEN}`) throw new HttpProblem(401, "Invalid access token");
  let match: RegExpExecArray | null;

  switch (route) {
    case "POST /api/v1/merchant/transactions/init-transaction": {
      if (body.contractCode !== keys.contractCode)
        throw new HttpProblem(422, "Invalid contract code");
      const p = store.addPayment("monnify", {
        reference: body.paymentReference,
        amount: toHundredths(body.amount),
        currency: body.currencyCode ?? "NGN",
        email: body.customerEmail,
        name: body.customerName,
        redirectUrl: body.redirectUrl,
        metadata: body.metaData ?? {},
      });
      return ok({
        transactionReference: p.providerReference,
        paymentReference: p.reference,
        checkoutUrl: store.checkoutUrl(p),
      });
    }
    case "GET /api/v2/merchant/transactions/query": {
      const reference = query.get("paymentReference");
      const p = reference
        ? store.payment("monnify", { reference })
        : store.payment("monnify", { providerReference: query.get("transactionReference") ?? "" });
      return ok(monnifyPayment(known(p)));
    }
    case "POST /api/v1/refunds/initiate-refund":
      return ok(
        refund(
          store.addRefund(
            store.payment("monnify", { providerReference: String(body.transactionReference) }),
            body.refundAmount == null ? undefined : toHundredths(body.refundAmount),
            body.refundReference,
          ),
        ),
      );
    case "GET /api/v1/banks":
      return ok(BANKS.map(({ name, code }) => ({ name, code })));
    case "GET /api/v1/disbursements/account/validate":
    case "GET /api/v2/disbursements/account/validate": {
      const accountNumber = checkAccount(query.get("accountNumber"), query.get("bankCode"));
      return ok({ accountNumber, accountName: ACCOUNT_NAME, bankCode: query.get("bankCode") });
    }
    case "POST /api/v2/disbursements/single": {
      const t = store.addTransfer("monnify", {
        reference: body.reference,
        amount: toHundredths(body.amount),
        currency: body.currency ?? body.currencyCode ?? "NGN",
        accountNumber: body.destinationAccountNumber,
        bankCode: body.destinationBankCode,
      });
      // The real reply leaves out the currency and Monnify's own reference.
      const { currency: _, transactionReference: __, ...reply } = monnifyTransfer(t);
      return ok(reply);
    }
    case "GET /api/v2/disbursements/single/summary": {
      const t = store.transfer("monnify", { reference: query.get("reference") ?? "" });
      if (!t) throw new HttpProblem(404, "Transfer not found");
      return ok(monnifyTransfer(t));
    }
    case "GET /api/v2/disbursements/wallet-balance": {
      const balance = (store.balance("monnify", "NGN") / 100).toFixed(2);
      return ok({ availableBalance: balance, ledgerBalance: balance });
    }
  }

  match = /^GET \/api\/v2\/transactions\/(.+)$/.exec(route);
  if (match) {
    return ok(monnifyPayment(known(store.payment("monnify", { providerReference: match[1]! }))));
  }
  match = /^GET \/api\/v1\/refunds\/(.+)$/.exec(route);
  if (match) {
    const r = store.refunds.find((x) => x.provider === "monnify" && x.reference === match![1]);
    if (!r) throw new HttpProblem(404, "Refund not found");
    return ok(refund(r));
  }
  throw new HttpProblem(404, `The mock does not implement ${route} for Monnify`);
}

function known(p: MockPayment | undefined): MockPayment {
  if (!p) throw new HttpProblem(404, "Could not find transaction");
  return p;
}
