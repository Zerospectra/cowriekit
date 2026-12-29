import type { Json } from "../http.js";
import type { ProviderName } from "../types.js";
import { hmac } from "../webhook.js";
import { flutterwavePayment, flutterwaveTransfer } from "./apis/flutterwave.js";
import { monnifyPayment, monnifyTransfer } from "./apis/monnify.js";
import { paystackPayment, paystackTransfer } from "./apis/paystack.js";
import type { MockCredentials } from "./index.js";
import type { MockPayment, MockTransfer } from "./store.js";

export interface WebhookDelivery {
  id: number;
  provider: ProviderName;
  event: string;
  /** Your reference for the payment or transfer. */
  reference: string;
  url: string;
  /** The exact JSON that was sent. */
  body: string;
  /** HTTP status from your app, or undefined when it could not be reached. */
  status?: number;
  error?: string;
  sentAt: string;
}

export interface WebhookMessage {
  provider: ProviderName;
  event: string;
  reference: string;
  body: string;
}

function message(provider: ProviderName, event: string, reference: string, payload: Json) {
  return { provider, event, reference, body: JSON.stringify(payload) };
}

/** The webhook a provider sends for a finished payment, if it sends one at all. */
export function paymentMessage(p: MockPayment): WebhookMessage | undefined {
  if (p.status === "pending" || p.status === "abandoned") return undefined;
  if (p.provider === "flutterwave") {
    const event = "charge.completed";
    return message(p.provider, event, p.reference, { event, data: flutterwavePayment(p) });
  }
  // The other two stay silent about declined cards. Apps that wait for a
  // "failed" webhook would wait forever, so the mock must not send one.
  if (p.status === "failed") return undefined;
  if (p.provider === "paystack") {
    const event = "charge.success";
    return message(p.provider, event, p.reference, { event, data: paystackPayment(p) });
  }
  const eventType = "SUCCESSFUL_TRANSACTION";
  return message(p.provider, eventType, p.reference, { eventType, eventData: monnifyPayment(p) });
}

export function transferMessage(t: MockTransfer): WebhookMessage | undefined {
  if (t.status === "pending") return undefined;
  if (t.provider === "paystack") {
    const event = `transfer.${t.status}`;
    return message(t.provider, event, t.reference, { event, data: paystackTransfer(t) });
  }
  if (t.provider === "flutterwave") {
    const event = "transfer.completed";
    return message(t.provider, event, t.reference, { event, data: flutterwaveTransfer(t) });
  }
  const eventType = t.status === "success" ? "SUCCESSFUL_DISBURSEMENT" : "FAILED_DISBURSEMENT";
  return message(t.provider, eventType, t.reference, { eventType, eventData: monnifyTransfer(t) });
}

function signature(
  provider: ProviderName,
  body: string,
  keys: MockCredentials,
): Record<string, string> {
  switch (provider) {
    case "paystack":
      return { "x-paystack-signature": hmac("sha512", keys.paystack.secretKey, body, "hex") };
    case "flutterwave":
      return { "verif-hash": keys.flutterwave.webhookSecret };
    case "monnify":
      return { "monnify-signature": hmac("sha512", keys.monnify.secretKey, body, "hex") };
  }
}

export interface SenderOptions {
  url?: string;
  copies: number;
  retries: number;
  retryDelayMs: number;
  credentials: MockCredentials;
  log(line: string): void;
}

export class WebhookSender {
  readonly deliveries: WebhookDelivery[] = [];
  private lastId = 0;

  constructor(private readonly options: SenderOptions) {}

  async send(message: WebhookMessage | undefined, copies = this.options.copies) {
    const sent: WebhookDelivery[] = [];
    if (!message || !this.options.url) return sent;
    for (let copy = 0; copy < copies; copy++) {
      for (let attempt = 0; ; attempt++) {
        const delivery = await this.post(message, this.options.url);
        sent.push(delivery);
        const accepted =
          delivery.status !== undefined && delivery.status >= 200 && delivery.status < 300;
        if (accepted || attempt >= this.options.retries) break;
        await new Promise((r) => setTimeout(r, this.options.retryDelayMs * 2 ** attempt));
      }
    }
    return sent;
  }

  private async post(message: WebhookMessage, template: string): Promise<WebhookDelivery> {
    const url = template.replaceAll("{provider}", message.provider);
    const delivery: WebhookDelivery = {
      ...message,
      id: ++this.lastId,
      url,
      sentAt: new Date().toISOString(),
    };
    this.deliveries.push(delivery);
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...signature(message.provider, message.body, this.options.credentials),
        },
        body: message.body,
        redirect: "manual",
        signal: AbortSignal.timeout(10_000),
      });
      delivery.status = response.status;
      await response.body?.cancel();
    } catch (error) {
      const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error;
      delivery.error = cause instanceof Error ? cause.message || cause.name : String(cause);
    }
    const result = delivery.status ?? `FAILED: ${delivery.error}`;
    this.options.log(`webhook ${message.provider} ${message.event} -> ${url} ${result}`);
    return delivery;
  }
}
