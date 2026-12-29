import { ProviderError, ValidationError } from "../errors.js";
import { HttpClient, type HttpOptions, type HttpRequest, type Json } from "../http.js";
import { checkAmount } from "../money.js";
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

export interface PaystackOptions extends HttpOptions {
  secretKey: string;
}

const COUNTRIES: Record<string, string> = {
  NG: "nigeria",
  GH: "ghana",
  ZA: "south africa",
  KE: "kenya",
};

const RECIPIENT_TYPES: Record<string, string> = { NGN: "nuban", ZAR: "basa", GHS: "ghipss" };

const EVENTS: Record<string, WebhookEventType> = {
  "charge.success": "payment.succeeded",
  "charge.failed": "payment.failed",
  "transfer.success": "transfer.succeeded",
  "transfer.failed": "transfer.failed",
  "transfer.reversed": "transfer.reversed",
  "refund.processed": "refund.succeeded",
  "refund.failed": "refund.failed",
};

function paymentStatus(status: unknown): PaymentStatus {
  switch (status) {
    case "success":
      return "succeeded";
    case "failed":
      return "failed";
    case "abandoned":
      return "abandoned";
    case "reversed":
      return "reversed";
    default:
      return "pending";
  }
}

function settlementStatus(status: unknown): SettlementStatus {
  switch (status) {
    case "success":
    case "processed":
      return "succeeded";
    case "failed":
    case "abandoned":
    case "blocked":
    case "rejected":
      return "failed";
    case "reversed":
      return "reversed";
    default:
      return "pending";
  }
}

export class Paystack implements PaymentProvider {
  readonly name = "paystack" as const;
  private readonly http: HttpClient;
  private readonly secretKey: string;

  constructor(options: PaystackOptions) {
    this.secretKey = requireSecret(options.secretKey, "Paystack secretKey");
    this.http = new HttpClient("paystack", "https://api.paystack.co", options);
  }

  async createPayment(input: CreatePaymentInput): Promise<CreatedPayment> {
    const reference = checkPayment(input);
    if (reference.includes("_")) {
      throw new ValidationError("Paystack payment references cannot contain underscores");
    }
    const raw = await this.call({
      method: "POST",
      path: "/transaction/initialize",
      body: {
        email: input.customer.email,
        amount: input.amount,
        currency: input.currency,
        reference,
        callback_url: input.redirectUrl,
        metadata: {
          ...input.metadata,
          ...(input.description ? { description: input.description } : {}),
          ...(input.customer.name ? { customer_name: input.customer.name } : {}),
        },
      },
    });
    return {
      provider: this.name,
      reference: raw.data.reference,
      checkoutUrl: raw.data.authorization_url,
      raw,
    };
  }

  async verifyPayment(reference: string): Promise<Payment> {
    checkReference(reference);
    const raw = await this.call({
      method: "GET",
      path: `/transaction/verify/${encodeURIComponent(reference)}`,
    });
    return this.payment(raw.data);
  }

  async refundPayment(input: RefundInput): Promise<Refund> {
    checkReference(input.reference);
    if (input.amount !== undefined) checkAmount(input.amount);
    const raw = await this.call({
      method: "POST",
      path: "/refund",
      body: { transaction: input.reference, amount: input.amount, merchant_note: input.reason },
    });
    return { ...this.refund(raw.data), paymentReference: input.reference };
  }

  async listBanks(country = "NG"): Promise<Bank[]> {
    const name = COUNTRIES[country.toUpperCase()];
    if (!name) throw new ValidationError(`Paystack bank lists are not mapped for ${country}`);
    const raw = await this.call({
      method: "GET",
      path: "/bank",
      query: { country: name, perPage: "100", use_cursor: "false" },
    });
    return raw.data.map((b: Json) => ({ name: b.name, code: b.code }));
  }

  async resolveAccount(account: BankAccount): Promise<ResolvedAccount> {
    const raw = await this.call({
      method: "GET",
      path: "/bank/resolve",
      query: { account_number: account.accountNumber, bank_code: account.bankCode },
    });
    return { ...account, accountName: raw.data.account_name };
  }

  async createTransfer(input: CreateTransferInput): Promise<Transfer> {
    checkTransfer(input);
    if (!/^[a-z0-9_-]{16,}$/.test(input.reference)) {
      throw new ValidationError(
        "Paystack transfer references need 16 or more lowercase letters, digits, - or _",
      );
    }
    const type = RECIPIENT_TYPES[input.currency];
    if (!type)
      throw new ValidationError(`Paystack bank transfers are not mapped for ${input.currency}`);
    const recipient = await this.call({
      method: "POST",
      path: "/transferrecipient",
      body: {
        type,
        name: input.accountName,
        account_number: input.accountNumber,
        bank_code: input.bankCode,
        currency: input.currency,
      },
    });
    const raw = await this.call({
      method: "POST",
      path: "/transfer",
      body: {
        source: "balance",
        amount: input.amount,
        currency: input.currency,
        recipient: recipient.data.recipient_code,
        reference: input.reference,
        reason: input.reason,
      },
    });
    return this.transfer(raw.data);
  }

  async getTransfer(reference: string): Promise<Transfer> {
    checkReference(reference);
    const raw = await this.call({
      method: "GET",
      path: `/transfer/verify/${encodeURIComponent(reference)}`,
    });
    return this.transfer(raw.data);
  }

  async getBalance(currency = "NGN"): Promise<Balance> {
    const raw = await this.call({ method: "GET", path: "/balance" });
    const match = raw.data.find((b: Json) => b.currency === currency);
    if (!match) throw new ProviderError(this.name, 404, `no ${currency} balance`, raw);
    return { provider: this.name, currency, available: match.balance, raw: match };
  }

  parseWebhook(rawBody: string | Uint8Array, headers: HeadersLike): WebhookEvent {
    requireRawBody(rawBody);
    const signature = header(headers, "x-paystack-signature");
    if (!signature) rejectSignature("the x-paystack-signature header is missing");
    if (!safeEqual(signature, hmac("sha512", this.secretKey, rawBody, "hex"))) {
      rejectSignature("the signature does not match");
    }
    const raw = parseBody(rawBody);
    const providerType = String(raw.event);
    const data: Json = raw.data ?? {};
    const type = EVENTS[providerType] ?? "unknown";
    const event: WebhookEvent = {
      provider: this.name,
      type,
      providerType,
      // A payment can have several refunds, so its reference is not unique to one.
      idempotencyKey: eventKey(
        this.name,
        providerType,
        data.id ?? data.refund_reference ?? data.reference,
        rawBody,
      ),
      raw,
    };
    if (type.startsWith("payment.")) event.payment = this.payment(data);
    if (type.startsWith("transfer.")) event.transfer = this.transfer(data);
    if (type.startsWith("refund.")) event.refund = this.refund(data);
    return event;
  }

  private async call(req: HttpRequest): Promise<Json> {
    const raw = await this.http.request({
      ...req,
      headers: { authorization: `Bearer ${this.secretKey}` },
    });
    if (raw.status !== true) {
      throw new ProviderError(this.name, 400, String(raw.message ?? "request refused"), raw);
    }
    return raw;
  }

  private payment(data: Json): Payment {
    return {
      provider: this.name,
      reference: data.reference,
      providerReference: String(data.id),
      status: paymentStatus(data.status),
      amount: data.amount,
      currency: data.currency,
      fee: typeof data.fees === "number" ? data.fees : undefined,
      channel: optionalString(data.channel),
      paidAt: optionalString(data.paid_at ?? data.paidAt),
      customer: data.customer ? { email: optionalString(data.customer.email) } : undefined,
      metadata: readMetadata(data.metadata),
      raw: data,
    };
  }

  private refund(data: Json): Refund {
    return {
      provider: this.name,
      paymentReference: optionalString(data.transaction_reference ?? data.transaction?.reference),
      providerReference: String(data.id ?? data.refund_reference ?? ""),
      status: settlementStatus(data.status),
      // Refund webhooks send the amount as a string.
      amount: Number(data.amount),
      currency: optionalString(data.currency),
      raw: data,
    };
  }

  private transfer(data: Json): Transfer {
    return {
      provider: this.name,
      reference: data.reference,
      providerReference: optionalString(data.transfer_code),
      status: settlementStatus(data.status),
      amount: data.amount,
      currency: data.currency,
      raw: data,
    };
  }
}
