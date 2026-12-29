import { ProviderError, ValidationError } from "../errors.js";
import { HttpClient, type HttpOptions, type HttpRequest, type Json } from "../http.js";
import { checkAmount, readMajor, toMajor } from "../money.js";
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
  newReference,
  optionalString,
  readMetadata,
  requireSecret,
} from "../util.js";
import { header, hmac, parseBody, rejectSignature, requireRawBody, safeEqual } from "../webhook.js";

export interface MonnifyOptions extends HttpOptions {
  apiKey: string;
  secretKey: string;
  contractCode: string;
  /** Your Monnify wallet account number. Needed only for transfers. */
  sourceAccountNumber?: string;
  /** Use Monnify's sandbox instead of the live API. Ignored when baseUrl is set. */
  sandbox?: boolean;
}

const EVENTS: Record<string, WebhookEventType> = {
  SUCCESSFUL_TRANSACTION: "payment.succeeded",
  SUCCESSFUL_DISBURSEMENT: "transfer.succeeded",
  FAILED_DISBURSEMENT: "transfer.failed",
  REVERSED_DISBURSEMENT: "transfer.reversed",
  SUCCESSFUL_REFUND: "refund.succeeded",
  FAILED_REFUND: "refund.failed",
};

function paymentStatus(status: unknown): PaymentStatus {
  switch (status) {
    case "PAID":
    case "OVERPAID":
      return "succeeded";
    case "PARTIALLY_PAID":
      return "partially_paid";
    case "FAILED":
      return "failed";
    case "ABANDONED":
    case "CANCELLED":
    case "EXPIRED":
      return "abandoned";
    case "REVERSED":
      return "reversed";
    default:
      return "pending";
  }
}

function settlementStatus(status: unknown): SettlementStatus {
  switch (status) {
    case "SUCCESS":
    case "COMPLETED":
      return "succeeded";
    case "FAILED":
    case "EXPIRED":
      return "failed";
    case "REVERSED":
      return "reversed";
    default:
      return "pending";
  }
}

/** Limits from Monnify's own SDK. Checking here gives a clearer error. */
const MINIMUM = 2000;

function checkMinimum(amount: number): void {
  if (amount < MINIMUM) throw new ValidationError("Monnify's minimum amount is NGN 20.00 (2000)");
}

export class Monnify implements PaymentProvider {
  readonly name = "monnify" as const;
  private readonly http: HttpClient;
  private readonly options: MonnifyOptions;
  private token?: { value: string; expiresAt: number };
  private login?: Promise<string>;

  constructor(options: MonnifyOptions) {
    requireSecret(options.apiKey, "Monnify apiKey");
    requireSecret(options.secretKey, "Monnify secretKey");
    requireSecret(options.contractCode, "Monnify contractCode");
    this.options = options;
    this.http = new HttpClient(
      "monnify",
      options.sandbox ? "https://sandbox.monnify.com" : "https://api.monnify.com",
      options,
    );
  }

  async createPayment(input: CreatePaymentInput): Promise<CreatedPayment> {
    const reference = checkPayment(input);
    checkMinimum(input.amount);
    const { name, email } = input.customer;
    const body = await this.call({
      method: "POST",
      path: "/api/v1/merchant/transactions/init-transaction",
      body: {
        amount: toMajor(input.amount),
        currencyCode: input.currency,
        contractCode: this.options.contractCode,
        customerEmail: email,
        // Names under three characters are refused.
        customerName: name && name.length >= 3 ? name : email,
        paymentReference: reference,
        paymentDescription: input.description ?? `Payment ${reference}`,
        redirectUrl: input.redirectUrl,
        metaData: input.metadata,
      },
    });
    return { provider: this.name, reference, checkoutUrl: body.checkoutUrl, raw: body };
  }

  async verifyPayment(reference: string): Promise<Payment> {
    checkReference(reference);
    return this.payment(
      await this.call({
        method: "GET",
        path: "/api/v2/merchant/transactions/query",
        query: { paymentReference: reference },
      }),
    );
  }

  async refundPayment(input: RefundInput): Promise<Refund> {
    if (input.amount !== undefined) {
      checkAmount(input.amount);
      checkMinimum(input.amount);
    }
    if ((input.reason?.length ?? 0) > 64) {
      throw new ValidationError("Monnify refund reasons are limited to 64 characters");
    }
    const payment = await this.verifyPayment(input.reference);
    const body = await this.call({
      method: "POST",
      path: "/api/v1/refunds/initiate-refund",
      body: {
        transactionReference: payment.providerReference,
        refundReference: newReference("rf"),
        refundAmount: toMajor(input.amount ?? payment.amount),
        refundReason: input.reason ?? "Refund",
        customerNote: "Refund",
      },
    });
    return { ...this.refund(body), paymentReference: input.reference, currency: payment.currency };
  }

  async listBanks(country = "NG"): Promise<Bank[]> {
    if (country.toUpperCase() !== "NG")
      throw new ValidationError("Monnify only covers Nigeria (NG)");
    const body = await this.call({ method: "GET", path: "/api/v1/banks" });
    return body.map((b: Json) => ({ name: b.name, code: b.code }));
  }

  async resolveAccount(account: BankAccount): Promise<ResolvedAccount> {
    const body = await this.call({
      method: "GET",
      path: "/api/v2/disbursements/account/validate",
      query: { accountNumber: account.accountNumber, bankCode: account.bankCode },
    });
    return { ...account, accountName: body.accountName };
  }

  /** Accounts with OTP on transfers get "pending" until the OTP is authorized. */
  async createTransfer(input: CreateTransferInput): Promise<Transfer> {
    checkTransfer(input);
    checkMinimum(input.amount);
    const source = requireSecret(this.options.sourceAccountNumber, "Monnify sourceAccountNumber");
    const body = await this.call({
      method: "POST",
      path: "/api/v2/disbursements/single",
      body: {
        amount: toMajor(input.amount),
        reference: input.reference,
        narration: input.reason ?? `Transfer ${input.reference}`,
        destinationBankCode: input.bankCode,
        destinationAccountNumber: input.accountNumber,
        destinationAccountName: input.accountName,
        currency: input.currency,
        sourceAccountNumber: source,
      },
    });
    return this.transfer({ currency: input.currency, ...body });
  }

  async getTransfer(reference: string): Promise<Transfer> {
    checkReference(reference);
    return this.transfer(
      await this.call({
        method: "GET",
        path: "/api/v2/disbursements/single/summary",
        query: { reference },
      }),
    );
  }

  async getBalance(currency = "NGN"): Promise<Balance> {
    if (currency !== "NGN") throw new ValidationError("Monnify wallets are in NGN");
    const accountNumber = requireSecret(
      this.options.sourceAccountNumber,
      "Monnify sourceAccountNumber",
    );
    const body = await this.call({
      method: "GET",
      path: "/api/v2/disbursements/wallet-balance",
      query: { accountNumber },
    });
    return {
      provider: this.name,
      currency,
      available: readMajor(body.availableBalance),
      raw: body,
    };
  }

  parseWebhook(rawBody: string | Uint8Array, headers: HeadersLike): WebhookEvent {
    requireRawBody(rawBody);
    const signature = header(headers, "monnify-signature");
    if (!signature) rejectSignature("the monnify-signature header is missing");
    if (!safeEqual(signature, hmac("sha512", this.options.secretKey, rawBody, "hex"))) {
      rejectSignature("the signature does not match");
    }
    const raw = parseBody(rawBody);
    const providerType = String(raw.eventType);
    const data: Json = raw.eventData ?? {};
    let type = EVENTS[providerType] ?? "unknown";
    const id = data.refundReference ?? data.transactionReference ?? data.reference;
    const event: WebhookEvent = {
      provider: this.name,
      type,
      providerType,
      idempotencyKey: eventKey(this.name, providerType, id, rawBody),
      raw,
    };
    if (type.startsWith("payment.")) {
      event.payment = this.payment(data);
      // An underpaid bank transfer must not look like a completed payment.
      if (event.payment.status !== "succeeded") type = event.type = "unknown";
    }
    if (type.startsWith("transfer.")) event.transfer = this.transfer(data);
    if (type.startsWith("refund.")) event.refund = this.refund(data);
    return event;
  }

  private async call(req: HttpRequest): Promise<Json> {
    try {
      return await this.authed(req);
    } catch (error) {
      // A revoked token is refused before anything runs, so one retry is safe.
      if (!(error instanceof ProviderError) || error.status !== 401) throw error;
      this.token = undefined;
      return this.authed(req);
    }
  }

  private async authed(req: HttpRequest): Promise<Json> {
    const token = await this.accessToken();
    return this.unwrap(
      await this.http.request({
        ...req,
        headers: { authorization: `Bearer ${token}` },
      }),
    );
  }

  private accessToken(): Promise<string> {
    if (this.token && this.token.expiresAt > Date.now()) return Promise.resolve(this.token.value);
    // Concurrent callers share one login.
    this.login ??= this.authenticate().finally(() => {
      this.login = undefined;
    });
    return this.login;
  }

  private async authenticate(): Promise<string> {
    const { apiKey, secretKey } = this.options;
    const basic = Buffer.from(`${apiKey}:${secretKey}`).toString("base64");
    const body = this.unwrap(
      await this.http.request({
        method: "POST",
        path: "/api/v1/auth/login",
        headers: { authorization: `Basic ${basic}` },
      }),
    );
    // Renew a minute early so a token never expires mid-request.
    this.token = {
      value: body.accessToken,
      expiresAt: Date.now() + (Number(body.expiresIn) - 60) * 1000,
    };
    return this.token.value;
  }

  private unwrap(raw: Json): Json {
    if (raw.requestSuccessful !== true) {
      throw new ProviderError(
        this.name,
        400,
        String(raw.responseMessage ?? "request refused"),
        raw,
      );
    }
    return raw.responseBody;
  }

  private payment(data: Json): Payment {
    const status = paymentStatus(data.paymentStatus);
    const customer = data.customer ?? data.customerDTO;
    return {
      provider: this.name,
      reference: data.paymentReference,
      providerReference: data.transactionReference,
      status,
      amount: readMajor(data.amountPaid ?? data.amount ?? data.totalPayable ?? 0),
      currency: data.currency ?? data.currencyCode,
      channel: optionalString(data.paymentMethod),
      paidAt: optionalString(data.paidOn),
      customer: customer
        ? { email: optionalString(customer.email), name: optionalString(customer.name) }
        : undefined,
      metadata: readMetadata(data.metaData),
      raw: data,
    };
  }

  private refund(data: Json): Refund {
    return {
      provider: this.name,
      paymentReference: optionalString(data.paymentReference),
      providerReference: String(data.refundReference),
      status: settlementStatus(data.refundStatus),
      amount: readMajor(data.refundAmount),
      raw: data,
    };
  }

  private transfer(data: Json): Transfer {
    return {
      provider: this.name,
      reference: data.reference,
      providerReference: optionalString(data.transactionReference),
      status: settlementStatus(data.status),
      amount: readMajor(data.amount),
      currency: data.currency ?? "NGN",
      raw: data,
    };
  }
}
