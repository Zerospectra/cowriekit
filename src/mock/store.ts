import { randomBytes } from "node:crypto";
import type { Json } from "../http.js";
import type { ProviderName } from "../types.js";

export type Outcome = "success" | "failed" | "abandoned" | "underpaid";

export interface MockPayment {
  id: number;
  provider: ProviderName;
  reference: string;
  providerReference: string;
  /** Secret part of the checkout link. */
  token: string;
  amount: number;
  /** What the customer actually paid. */
  amountPaid: number;
  currency: string;
  email: string;
  name?: string;
  redirectUrl?: string;
  metadata: Json;
  status: "pending" | Outcome;
  refunded: number;
  createdAt: string;
  paidAt?: string;
}

export interface MockTransfer {
  id: number;
  provider: ProviderName;
  reference: string;
  code: string;
  amount: number;
  currency: string;
  accountNumber: string;
  bankCode: string;
  status: "pending" | "success" | "failed";
  createdAt: string;
}

export interface MockRefund {
  id: number;
  provider: ProviderName;
  reference: string;
  payment: MockPayment;
  amount: number;
}

export interface ApiRequest {
  method: string;
  path: string;
  query: URLSearchParams;
  body: Json;
  authorization: string;
}

export interface Reply {
  status: number;
  body: unknown;
}

/** A request the real provider would refuse. */
export class HttpProblem extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export const BANKS = [
  { id: 1, name: "Access Bank", code: "044" },
  { id: 2, name: "Guaranty Trust Bank", code: "058" },
  { id: 3, name: "United Bank For Africa", code: "033" },
  { id: 4, name: "Zenith Bank", code: "057" },
];
export const ACCOUNT_NAME = "TEST ACCOUNT";
/** Every provider starts with 1,000,000.00 in each currency. */
const OPENING_BALANCE = 100_000_000;

export const toHundredths = (value: unknown) => Math.round(Number(value) * 100);

export function checkAccount(accountNumber: unknown, bankCode: unknown): string {
  if (typeof accountNumber !== "string" || !/^\d{10}$/.test(accountNumber)) {
    throw new HttpProblem(400, "Account number must be 10 digits");
  }
  if (!BANKS.some((bank) => bank.code === bankCode)) {
    throw new HttpProblem(400, "Unknown bank code");
  }
  return accountNumber;
}

function checkAmount(amount: number): void {
  if (!Number.isSafeInteger(amount) || amount <= 0) throw new HttpProblem(400, "Invalid amount");
}

export function isHttpUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try {
    return ["http:", "https:"].includes(new URL(value).protocol);
  } catch {
    return false;
  }
}

/** Everything the mock remembers. Nothing is written to disk. */
export class Store {
  payments: MockPayment[] = [];
  transfers: MockTransfer[] = [];
  refunds: MockRefund[] = [];
  recipients = new Map<string, { accountNumber: string; bankCode: string }>();
  private lastId = 1000;

  constructor(private readonly origin: () => string) {}

  nextId(): number {
    return ++this.lastId;
  }

  clear(): void {
    this.payments = [];
    this.transfers = [];
    this.refunds = [];
    this.recipients.clear();
  }

  payment(provider: ProviderName, match: Partial<MockPayment>): MockPayment | undefined {
    return find(this.payments, { ...match, provider });
  }

  transfer(provider: ProviderName, match: Partial<MockTransfer>): MockTransfer | undefined {
    return find(this.transfers, { ...match, provider });
  }

  checkoutUrl(payment: MockPayment): string {
    return `${this.origin()}/checkout/${payment.token}`;
  }

  balance(provider: ProviderName, currency: string): number {
    return this.transfers
      .filter((t) => t.provider === provider && t.currency === currency && t.status !== "failed")
      .reduce((left, t) => left - t.amount, OPENING_BALANCE);
  }

  addPayment(
    provider: ProviderName,
    input: Pick<
      MockPayment,
      "reference" | "amount" | "currency" | "email" | "name" | "redirectUrl" | "metadata"
    >,
  ): MockPayment {
    if (!input.reference) throw new HttpProblem(400, "A transaction reference is required");
    checkAmount(input.amount);
    if (!input.email) throw new HttpProblem(400, "A customer email is required");
    if (input.redirectUrl && !isHttpUrl(input.redirectUrl)) {
      throw new HttpProblem(400, "Invalid redirect URL");
    }
    if (this.payment(provider, { reference: input.reference })) {
      throw new HttpProblem(400, "Duplicate Transaction Reference");
    }
    const id = this.nextId();
    const payment: MockPayment = {
      ...input,
      id,
      provider,
      status: "pending",
      amountPaid: 0,
      refunded: 0,
      token: randomBytes(12).toString("hex"),
      providerReference: provider === "monnify" ? `MNFY|MOCK|${id}` : String(id),
      createdAt: new Date().toISOString(),
    };
    this.payments.push(payment);
    return payment;
  }

  addRefund(payment: MockPayment | undefined, amount?: number, reference?: string): MockRefund {
    if (!payment) throw new HttpProblem(404, "Transaction not found");
    if (payment.amountPaid === 0) throw new HttpProblem(400, "Transaction has not been paid");
    const left = payment.amountPaid - payment.refunded;
    const value = amount ?? left;
    checkAmount(value);
    if (value > left) {
      throw new HttpProblem(400, "Refund is more than the amount left on the transaction");
    }
    if (reference && find(this.refunds, { provider: payment.provider, reference })) {
      throw new HttpProblem(400, "Duplicate refund reference");
    }
    payment.refunded += value;
    const id = this.nextId();
    const refund = {
      id,
      provider: payment.provider,
      reference: reference ?? String(id),
      payment,
      amount: value,
    };
    this.refunds.push(refund);
    return refund;
  }

  addTransfer(
    provider: ProviderName,
    input: Pick<MockTransfer, "reference" | "amount" | "currency" | "accountNumber" | "bankCode">,
  ): MockTransfer {
    if (!input.reference) throw new HttpProblem(400, "A transfer reference is required");
    checkAmount(input.amount);
    checkAccount(input.accountNumber, input.bankCode);
    if (this.transfer(provider, { reference: input.reference })) {
      throw new HttpProblem(400, "Duplicate transfer reference");
    }
    if (input.amount > this.balance(provider, input.currency)) {
      throw new HttpProblem(400, "Your balance is not enough to fulfil this request");
    }
    const id = this.nextId();
    const transfer: MockTransfer = {
      ...input,
      id,
      provider,
      code: `TRF_mock${id}`,
      status: "pending",
      createdAt: new Date().toISOString(),
    };
    this.transfers.push(transfer);
    return transfer;
  }
}

function find<T extends object>(items: T[], match: Partial<T>): T | undefined {
  const wanted = Object.entries(match) as [keyof T, unknown][];
  return items.find((item) => wanted.every(([key, value]) => item[key] === value));
}
