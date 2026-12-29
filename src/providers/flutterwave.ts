import { ProviderError, ValidationError } from "../errors.js";
import { HttpClient, type HttpOptions, type HttpRequest, type Json } from "../http.js";
import { checkAmount, checkCurrency, readMajor, toMajor } from "../money.js";
import type {
  Balance,
  Bank,
  BankAccount,
  CreatedPayment,
  CreatePaymentInput,
  CreateTransferInput,
  HeadersLike,
  Payment,
  PaymentProvider,
  PaymentStatus,
  Refund,
  RefundInput,
  ResolvedAccount,
  SettlementStatus,
  Transfer,
  WebhookEvent,
  WebhookEventType,
} from "../types.js";
import {
  checkPayment,
  checkReference,
  checkTransfer,
  eventKey,
  optionalString,
  readMetadata,
  requireSecret,
} from "../util.js";
import { header, hmac, parseBody, rejectSignature, requireRawBody, safeEqual } from "../webhook.js";

export interface FlutterwaveOptions extends HttpOptions {
  /** A v3 secret key (FLWSECK_...). The v4 OAuth API is not supported. */
  secretKey: string;
  /** The "secret hash" from your dashboard. Needed only to receive webhooks. */
  webhookSecret?: string;
}

function paymentStatus(status: unknown): PaymentStatus {
  switch (String(status).toLowerCase()) {
    case "successful":
      return "succeeded";
    case "failed":
      return "failed";
    case "cancelled":
      return "abandoned";
    default:
      return "pending";
  }
}

function settlementStatus(status: unknown): SettlementStatus {
  const value = String(status).toLowerCase();
  if (value === "successful" || value.startsWith("completed")) return "succeeded";
  if (value === "failed") return "failed";
  return "pending";
}

export class Flutterwave implements PaymentProvider {
  readonly name = "flutterwave" as const;
  private readonly http: HttpClient;
  private readonly secretKey: string;
  private readonly webhookSecret?: string;

  constructor(options: FlutterwaveOptions) {
    this.secretKey = requireSecret(options.secretKey, "Flutterwave secretKey");
    this.webhookSecret = options.webhookSecret;
    this.http = new HttpClient("flutterwave", "https://api.flutterwave.com/v3", options);
  }

  async createPayment(input: CreatePaymentInput): Promise<CreatedPayment> {
    const reference = checkPayment(input);
    if (!input.redirectUrl) throw new ValidationError("Flutterwave requires redirectUrl");
    const raw = await this.call({
      method: "POST",
      path: "/payments",
      body: {
        tx_ref: reference,
        amount: toMajor(input.amount),
        currency: input.currency,
        redirect_url: input.redirectUrl,
        customer: {
          email: input.customer.email,
          name: input.customer.name,
          phonenumber: input.customer.phone,
        },
        meta: input.metadata,
        customizations: input.description ? { description: input.description } : undefined,
      },
    });
    return { provider: this.name, reference, checkoutUrl: raw.data.link, raw };
  }

  /**
   * Flutterwave creates the transaction only once the customer tries to pay, so
   * an untouched checkout throws ProviderError rather than returning "pending".
   */
  async verifyPayment(reference: string): Promise<Payment> {
    checkReference(reference);
    const raw = await this.call({
      method: "GET",
      path: "/transactions/verify_by_reference",
      query: { tx_ref: reference },
    });
    return this.payment(raw.data);
  }

  async refundPayment(input: RefundInput): Promise<Refund> {
    if (input.amount !== undefined) checkAmount(input.amount);
    // Refunds take Flutterwave's numeric id, so look it up first.
    const payment = await this.verifyPayment(input.reference);
    const raw = await this.call({
      method: "POST",
      path: `/transactions/${encodeURIComponent(payment.providerReference)}/refund`,
      body: {
        amount: input.amount === undefined ? undefined : toMajor(input.amount),
        comments: input.reason,
      },
    });
    return {
      provider: this.name,
      paymentReference: input.reference,
      providerReference: String(raw.data.id),
      status: settlementStatus(raw.data.status),
      amount: readMajor(raw.data.amount_refunded),
      currency: payment.currency,
      raw: raw.data,
    };
  }

  async listBanks(country = "NG"): Promise<Bank[]> {
    const raw = await this.call({
      method: "GET",
      path: `/banks/${encodeURIComponent(country.toUpperCase())}`,
    });
    return raw.data.map((b: Json) => ({ name: b.name, code: String(b.code) }));
  }

  async resolveAccount(account: BankAccount): Promise<ResolvedAccount> {
    const raw = await this.call({
      method: "POST",
      path: "/accounts/resolve",
      body: { account_number: account.accountNumber, account_bank: account.bankCode },
    });
    return { ...account, accountName: raw.data.account_name };
  }

  async createTransfer(input: CreateTransferInput): Promise<Transfer> {
    checkTransfer(input);
    const raw = await this.call({
      method: "POST",
      path: "/transfers",
      body: {
        account_bank: input.bankCode,
        account_number: input.accountNumber,
        beneficiary_name: input.accountName,
        amount: toMajor(input.amount),
        currency: input.currency,
        debit_currency: input.currency,
        reference: input.reference,
        narration: input.reason,
      },
    });
    return this.transfer(raw.data);
  }

  async getTransfer(reference: string): Promise<Transfer> {
    checkReference(reference);
    const raw = await this.call({ method: "GET", path: "/transfers", query: { reference } });
    // Never trust the filter alone: another transfer's status would be dangerous.
    const match = (Array.isArray(raw.data) ? raw.data : []).find(
      (t: Json) => t.reference === reference,
    );
    if (!match) throw new ProviderError(this.name, 404, `no transfer ${reference}`, raw);
    return this.transfer(match);
  }

  async getBalance(currency = "NGN"): Promise<Balance> {
    checkCurrency(currency);
    const raw = await this.call({ method: "GET", path: `/balances/${currency}` });
    return {
      provider: this.name,
      currency,
      available: readMajor(raw.data.available_balance),
      raw: raw.data,
    };
  }

  parseWebhook(rawBody: string | Uint8Array, headers: HeadersLike): WebhookEvent {
    requireRawBody(rawBody);
    const secret = requireSecret(this.webhookSecret, "Flutterwave webhookSecret");
    const signature = header(headers, "flutterwave-signature");
    const hash = header(headers, "verif-hash");
    if (signature) {
      if (!safeEqual(signature, hmac("sha256", secret, rawBody, "base64"))) {
        rejectSignature("the flutterwave-signature header does not match");
      }
    } else if (!hash) {
      rejectSignature("the verif-hash header is missing");
    } else if (!safeEqual(hash, secret)) {
      rejectSignature("the verif-hash header does not match");
    }
    const raw = parseBody(rawBody);
    const providerType = String(raw.event ?? raw["event.type"]);
    const data: Json = raw.data ?? {};
    const event: WebhookEvent = {
      provider: this.name,
      type: "unknown",
      providerType,
      // One id can be reported as pending and later as successful.
      idempotencyKey: eventKey(
        this.name,
        providerType,
        data.id == null ? undefined : `${data.id}:${data.status}`,
        rawBody,
      ),
      raw,
    };
    if (providerType === "charge.completed") {
      event.payment = this.payment({ ...data, meta: data.meta ?? raw.meta_data });
      event.type = outcome("payment", event.payment.status);
    } else if (providerType === "transfer.completed") {
      event.transfer = this.transfer(data);
      event.type = outcome("transfer", event.transfer.status);
    }
    return event;
  }

  private async call(req: HttpRequest): Promise<Json> {
    const raw = await this.http.request({
      ...req,
      headers: { authorization: `Bearer ${this.secretKey}` },
    });
    if (raw.status !== "success") {
      throw new ProviderError(this.name, 400, String(raw.message ?? "request refused"), raw);
    }
    return raw;
  }

  private payment(data: Json): Payment {
    return {
      provider: this.name,
      reference: data.tx_ref,
      providerReference: String(data.id),
      status: paymentStatus(data.status),
      amount: readMajor(data.amount),
      currency: data.currency,
      fee: data.app_fee == null ? undefined : readMajor(data.app_fee),
      channel: optionalString(data.payment_type),
      paidAt: data.status === "successful" ? optionalString(data.created_at) : undefined,
      customer: data.customer
        ? { email: optionalString(data.customer.email), name: optionalString(data.customer.name) }
        : undefined,
      metadata: readMetadata(data.meta),
      raw: data,
    };
  }

  private transfer(data: Json): Transfer {
    return {
      provider: this.name,
      reference: data.reference,
      providerReference: String(data.id),
      status: settlementStatus(data.status),
      amount: readMajor(data.amount),
      currency: data.currency,
      raw: data,
    };
  }
}

function outcome(kind: "payment" | "transfer", status: string): WebhookEventType {
  return status === "succeeded" || status === "failed" ? `${kind}.${status}` : "unknown";
}
