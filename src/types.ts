export type ProviderName = "paystack" | "flutterwave" | "monnify";

/** ISO 4217 code, for example "NGN", "GHS" or "KES". */
export type Currency = string;

export interface Customer {
  email: string;
  name?: string;
  phone?: string;
}

export interface CreatePaymentInput {
  /** Integer in hundredths of the currency: 500000 is NGN 5,000.00. */
  amount: number;
  currency: Currency;
  customer: Customer;
  /** Your own unique reference. Generated when omitted. */
  reference?: string;
  /** Where the customer is sent after checkout. Required by Flutterwave. */
  redirectUrl?: string;
  description?: string;
  metadata?: Record<string, string | number | boolean>;
}

export interface CreatedPayment {
  provider: ProviderName;
  reference: string;
  checkoutUrl: string;
  raw: unknown;
}

export type PaymentStatus =
  "succeeded" | "pending" | "failed" | "abandoned" | "partially_paid" | "reversed";

export interface Payment {
  provider: ProviderName;
  reference: string;
  /** The provider's own identifier for the transaction. */
  providerReference: string;
  status: PaymentStatus;
  /** Amount in hundredths. For Monnify this is what was actually paid. */
  amount: number;
  currency: Currency;
  /** Fee in hundredths, when the provider reports one. */
  fee?: number;
  channel?: string;
  /** As the provider sent it. Monnify uses "25/07/2022 11:20:20 AM", not ISO 8601. */
  paidAt?: string;
  customer?: { email?: string; name?: string };
  metadata?: Record<string, unknown>;
  raw: unknown;
}

export interface RefundInput {
  /** The reference of the original payment. */
  reference: string;
  /** Integer in hundredths. Omit for a full refund. */
  amount?: number;
  reason?: string;
}

export type SettlementStatus = "pending" | "succeeded" | "failed" | "reversed";

export interface Refund {
  provider: ProviderName;
  /** Reference of the original payment, when known. */
  paymentReference?: string;
  providerReference: string;
  status: SettlementStatus;
  amount: number;
  currency?: Currency;
  raw: unknown;
}

export interface Bank {
  name: string;
  code: string;
}

export interface BankAccount {
  accountNumber: string;
  bankCode: string;
}

export interface ResolvedAccount extends BankAccount {
  accountName: string;
}

export interface CreateTransferInput extends BankAccount {
  /** Integer in hundredths. */
  amount: number;
  currency: Currency;
  accountName: string;
  /**
   * Required and must be unique. Store it before calling, so that a timed-out
   * transfer can be looked up instead of sent twice.
   */
  reference: string;
  reason?: string;
}

export interface Transfer {
  provider: ProviderName;
  reference: string;
  providerReference?: string;
  status: SettlementStatus;
  amount: number;
  currency: Currency;
  raw: unknown;
}

export interface Balance {
  provider: ProviderName;
  currency: Currency;
  /** Money you can pay out now, in hundredths. */
  available: number;
  raw: unknown;
}

export type WebhookEventType =
  | "payment.succeeded"
  | "payment.failed"
  | "transfer.succeeded"
  | "transfer.failed"
  | "transfer.reversed"
  | "refund.succeeded"
  | "refund.failed"
  | "unknown";

export interface WebhookEvent {
  provider: ProviderName;
  type: WebhookEventType;
  /** The event name exactly as the provider sent it. */
  providerType: string;
  /** Stable across redeliveries. Store it to process each event only once. */
  idempotencyKey: string;
  payment?: Payment;
  transfer?: Transfer;
  refund?: Refund;
  raw: unknown;
}

export type HeadersLike =
  { get(name: string): string | null } | Record<string, string | string[] | undefined>;

export interface PaymentProvider {
  readonly name: ProviderName;
  createPayment(input: CreatePaymentInput): Promise<CreatedPayment>;
  /** Looks up a payment by your reference. Throws ProviderError when it is unknown. */
  verifyPayment(reference: string): Promise<Payment>;
  refundPayment(input: RefundInput): Promise<Refund>;
  /** `country` is an ISO 3166 alpha-2 code. Defaults to "NG". */
  listBanks(country?: string): Promise<Bank[]>;
  resolveAccount(account: BankAccount): Promise<ResolvedAccount>;
  createTransfer(input: CreateTransferInput): Promise<Transfer>;
  getTransfer(reference: string): Promise<Transfer>;
  /** Defaults to "NGN". */
  getBalance(currency?: Currency): Promise<Balance>;
  /**
   * Checks the signature, then normalizes the event. Pass the raw request body,
   * not a parsed object. Throws WebhookSignatureError when the check fails.
   */
  parseWebhook(rawBody: string | Uint8Array, headers: HeadersLike): WebhookEvent;
}
