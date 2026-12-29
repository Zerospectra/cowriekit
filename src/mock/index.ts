import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { ValidationError } from "../errors.js";
import type { Json } from "../http.js";
import type { ProviderName } from "../types.js";
import { flutterwaveApi } from "./apis/flutterwave.js";
import { monnifyApi } from "./apis/monnify.js";
import { paystackApi } from "./apis/paystack.js";
import { checkoutPage, messagePage } from "./checkout.js";
import { dashboardPage } from "./dashboard.js";
import {
  type ApiRequest,
  HttpProblem,
  isHttpUrl,
  type MockPayment,
  type MockTransfer,
  type Outcome,
  type Reply,
  Store,
} from "./store.js";
import {
  paymentMessage,
  transferMessage,
  type WebhookDelivery,
  WebhookSender,
} from "./webhooks.js";

export type { Outcome } from "./store.js";
export type { WebhookDelivery } from "./webhooks.js";

export interface MockCredentials {
  paystack: { secretKey: string };
  flutterwave: { secretKey: string; webhookSecret: string };
  monnify: {
    apiKey: string;
    secretKey: string;
    contractCode: string;
    sourceAccountNumber: string;
  };
}

/** What the mock accepts by default. None of these work anywhere else. */
export const MOCK_CREDENTIALS: MockCredentials = {
  paystack: { secretKey: "sk_test_cowriekit" },
  flutterwave: { secretKey: "FLWSECK_TEST-cowriekit", webhookSecret: "cowriekit-hash" },
  monnify: {
    apiKey: "MK_TEST_COWRIEKIT",
    secretKey: "cowriekit-monnify-secret",
    contractCode: "0000000000",
    sourceAccountNumber: "0000000001",
  },
};

export interface MockServerOptions {
  /** Default 0, which picks a free port. */
  port?: number;
  /** Default "127.0.0.1". */
  host?: string;
  /** Where to send webhooks. "{provider}" is replaced with the provider name. */
  webhookUrl?: string;
  /** Send each webhook this many times, to test duplicates. Default 1. */
  webhookCopies?: number;
  /** Extra attempts when your app does not answer with a 2xx. Default 0. */
  webhookRetries?: number;
  /** Wait before the first retry; it doubles each time. Default 500. */
  webhookRetryDelayMs?: number;
  /** Use your own test keys instead of MOCK_CREDENTIALS. Live keys are refused. */
  credentials?: { [P in ProviderName]?: Partial<MockCredentials[P]> };
  /** Called with one line per request and webhook. */
  log?: (line: string) => void;
}

export interface MockServer {
  /** Open this in a browser for the dashboard. */
  url: string;
  credentials: MockCredentials;
  /** Pass to a provider's `baseUrl` option. */
  baseUrl(provider: ProviderName): string;
  /** Finishes a payment as if the customer had acted, and sends the webhook. */
  completePayment(reference: string, outcome?: Outcome): Promise<WebhookDelivery[]>;
  /** Settles a pending transfer and sends the webhook. */
  completeTransfer(reference: string, outcome?: "success" | "failed"): Promise<WebhookDelivery[]>;
  /** Sends the webhook for a finished payment or transfer once more. */
  resendWebhook(reference: string): Promise<WebhookDelivery[]>;
  /** Makes the next `count` API calls to a provider answer with `status`. */
  failNext(provider: ProviderName, count?: number, status?: number): void;
  /** Every webhook sent so far. */
  readonly deliveries: readonly WebhookDelivery[];
  /** Forgets everything. */
  reset(): void;
  close(): Promise<void>;
}

const PROVIDERS: readonly string[] = ["paystack", "flutterwave", "monnify"];
const isProvider = (value: unknown): value is ProviderName => PROVIDERS.includes(value as string);
const OUTCOMES: readonly unknown[] = ["success", "failed", "abandoned", "underpaid"];
const isOutcome = (value: unknown): value is Outcome => OUTCOMES.includes(value);
const MAX_BODY = 1_000_000;

export async function startMockServer(options: MockServerOptions = {}): Promise<MockServer> {
  const host = options.host ?? "127.0.0.1";
  const log = options.log ?? (() => {});
  const credentials = readCredentials(options.credentials);
  if (
    options.webhookUrl !== undefined &&
    !isHttpUrl(options.webhookUrl.replaceAll("{provider}", "x"))
  ) {
    throw new ValidationError("webhookUrl must be an http or https URL");
  }

  let origin = "";
  const store = new Store(() => origin);
  const failures = new Map<ProviderName, { count: number; status: number }>();
  const webhooks = new WebhookSender({
    url: options.webhookUrl,
    copies: options.webhookCopies ?? 1,
    retries: options.webhookRetries ?? 0,
    retryDelayMs: options.webhookRetryDelayMs ?? 500,
    credentials,
    log,
  });

  // ---- actions, shared by the checkout page, the CLI and the test API ------

  async function finishPayment(p: MockPayment, outcome: Outcome) {
    if (p.status !== "pending") {
      throw new HttpProblem(409, `payment ${p.reference} is already ${p.status}`);
    }
    if (outcome === "underpaid" && p.provider !== "monnify") {
      throw new HttpProblem(400, "only Monnify bank transfers can be underpaid");
    }
    p.status = outcome;
    if (outcome === "success") p.amountPaid = p.amount;
    if (outcome === "underpaid") p.amountPaid = Math.max(1, Math.floor(p.amount / 2));
    if (p.amountPaid > 0) p.paidAt = new Date().toISOString();
    return webhooks.send(paymentMessage(p));
  }

  async function finishTransfer(t: MockTransfer, outcome: "success" | "failed") {
    if (t.status !== "pending") {
      throw new HttpProblem(409, `transfer ${t.reference} is already ${t.status}`);
    }
    t.status = outcome;
    return webhooks.send(transferMessage(t));
  }

  async function resend(reference: unknown) {
    const items = [
      ...store.payments.filter((p) => p.reference === reference).map(paymentMessage),
      ...store.transfers.filter((t) => t.reference === reference).map(transferMessage),
    ];
    const message = only(items, "payment or transfer", reference);
    if (!message) throw new HttpProblem(409, `${String(reference)} has no webhook to send`);
    return webhooks.send(message, 1);
  }

  const payment = (reference: unknown) =>
    only(
      store.payments.filter((p) => p.reference === reference),
      "payment",
      reference,
    );
  const transfer = (reference: unknown) =>
    only(
      store.transfers.filter((t) => t.reference === reference),
      "transfer",
      reference,
    );

  function failNext(provider: unknown, count: unknown = 1, status: unknown = 503): void {
    if (!isProvider(provider)) throw new ValidationError(`Unknown provider: ${String(provider)}`);
    if (!Number.isInteger(count) || (count as number) < 0) {
      throw new ValidationError("count must be 0 or more");
    }
    if (!Number.isInteger(status) || (status as number) < 400 || (status as number) > 599) {
      throw new ValidationError("status must be 400 to 599");
    }
    failures.set(provider, { count: count as number, status: status as number });
  }

  function reset(): void {
    store.clear();
    failures.clear();
    webhooks.deliveries.length = 0;
  }

  // ---- HTTP ----------------------------------------------------------------

  function providerReply(provider: ProviderName, request: () => ApiRequest): Reply {
    try {
      const failure = failures.get(provider);
      if (failure && failure.count > 0) {
        failure.count--;
        throw new HttpProblem(failure.status, "Simulated failure");
      }
      const req = request();
      if (provider === "paystack") return paystackApi(req, store, credentials.paystack.secretKey);
      if (provider === "monnify") return monnifyApi(req, store, credentials.monnify);
      return flutterwaveApi(req, store, credentials.flutterwave.secretKey);
    } catch (error) {
      if (!(error instanceof HttpProblem)) throw error;
      return { status: error.status, body: providerError(provider, error.message) };
    }
  }

  async function control(action: string, body: Json): Promise<unknown> {
    switch (action) {
      case "GET state":
        return {
          webhookUrl: options.webhookUrl ?? null,
          // The token is the only thing protecting a checkout link.
          payments: store.payments.map(({ token: _, ...p }) => p),
          transfers: store.transfers,
          webhooks: webhooks.deliveries,
        };
      case "POST complete": {
        const outcome = body.outcome ?? "success";
        if (!isOutcome(outcome)) {
          throw new HttpProblem(400, "outcome must be success, failed, abandoned or underpaid");
        }
        return { webhooks: await finishPayment(payment(body.reference), outcome) };
      }
      case "POST complete-transfer": {
        const outcome = body.outcome ?? "success";
        if (outcome !== "success" && outcome !== "failed") {
          throw new HttpProblem(400, "outcome must be success or failed");
        }
        return { webhooks: await finishTransfer(transfer(body.reference), outcome) };
      }
      case "POST resend":
        return { webhooks: await resend(body.reference) };
      case "POST fail-next":
        failNext(body.provider, body.count, body.status);
        return { ok: true };
      case "POST reset":
        reset();
        return { ok: true };
      default:
        throw new HttpProblem(404, "Not found");
    }
  }

  async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://mock.invalid");
    const method = req.method ?? "GET";
    const text = await readBody(req);
    const pathname = decode(url.pathname);
    const [, first, ...rest] = pathname.split("/");

    if (isProvider(first)) {
      const reply = providerReply(first, () => ({
        method,
        path: `/${rest.join("/")}`,
        query: url.searchParams,
        body: parseJson(text),
        authorization: req.headers.authorization ?? "",
      }));
      log(`${method} ${pathname} ${reply.status}`);
      return json(res, reply.status, reply.body);
    }
    if (first === "checkout") {
      const p = store.payments.find((x) => x.token === rest[0]);
      if (!p) return html(res, 404, messagePage("Payment not found", "This link is not valid."));
      if (method === "POST") {
        const outcome = new URLSearchParams(text).get("outcome");
        if (!isOutcome(outcome)) throw new HttpProblem(400, "Unknown outcome");
        // A second submit (double click, back button) must not fail.
        if (p.status === "pending") await finishPayment(p, outcome);
        const target = redirectTarget(p);
        if (target) return void res.writeHead(303, { location: target }).end();
      }
      if (p.status === "pending") return html(res, 200, checkoutPage(p));
      return html(res, 200, messagePage(`Payment ${p.status}`, "You can close this page."));
    }
    if (first === "__mock") {
      // JSON only: a web page you visit cannot send that here without permission.
      if (method === "POST" && !/^application\/json\b/.test(req.headers["content-type"] ?? "")) {
        throw new HttpProblem(415, "send content-type: application/json");
      }
      return json(res, 200, await control(`${method} ${rest.join("/")}`, parseJson(text)));
    }
    if (pathname === "/" && method === "GET") return html(res, 200, dashboardPage());
    throw new HttpProblem(404, "Not found");
  }

  const server = createServer((req, res) => {
    route(req, res).catch((error: unknown) => {
      const status =
        error instanceof HttpProblem ? error.status : error instanceof ValidationError ? 400 : 500;
      if (res.headersSent) return void res.end();
      json(res, status, { message: error instanceof Error ? error.message : "error" });
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port ?? 0, host, () => {
      server.off("error", reject);
      resolve();
    });
  });
  origin = `http://${visitableHost(host)}:${(server.address() as AddressInfo).port}`;

  return {
    url: origin,
    credentials,
    baseUrl: (provider) => `${origin}/${provider}`,
    completePayment: async (reference, outcome = "success") =>
      finishPayment(payment(reference), outcome),
    completeTransfer: async (reference, outcome = "success") =>
      finishTransfer(transfer(reference), outcome),
    resendWebhook: resend,
    failNext,
    deliveries: webhooks.deliveries,
    reset,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        server.closeAllConnections();
      }),
  };
}

function readCredentials(own: MockServerOptions["credentials"] = {}): MockCredentials {
  const merged: MockCredentials = {
    paystack: { ...MOCK_CREDENTIALS.paystack, ...own.paystack },
    flutterwave: { ...MOCK_CREDENTIALS.flutterwave, ...own.flutterwave },
    monnify: { ...MOCK_CREDENTIALS.monnify, ...own.monnify },
  };
  const live =
    merged.paystack.secretKey.startsWith("sk_live_") ||
    /^FLWSECK-/.test(merged.flutterwave.secretKey) ||
    /^MK_(PROD|LIVE)_/.test(merged.monnify.apiKey);
  if (live)
    throw new ValidationError("That is a live key. Use only test keys with the mock server");
  return merged;
}

/** Providers have separate references, so one reference could match twice. */
function only<T>(items: T[], kind: string, reference: unknown): T {
  if (items.length === 0)
    throw new HttpProblem(404, `no ${kind} with reference ${String(reference)}`);
  if (items.length > 1) {
    throw new HttpProblem(409, `${String(reference)} exists more than once; use unique references`);
  }
  return items[0]!;
}

function providerError(provider: ProviderName, message: string): Json {
  if (provider === "paystack") return { status: false, message };
  if (provider === "flutterwave") return { status: "error", message, data: null };
  return { requestSuccessful: false, responseMessage: message, responseCode: "99" };
}

function redirectTarget(p: MockPayment): string | undefined {
  if (!p.redirectUrl) return undefined;
  const url = new URL(p.redirectUrl);
  const add = (values: Record<string, string>) => {
    for (const [key, value] of Object.entries(values)) url.searchParams.set(key, value);
  };
  if (p.provider === "paystack") add({ trxref: p.reference, reference: p.reference });
  if (p.provider === "monnify") add({ paymentReference: p.reference });
  if (p.provider === "flutterwave") {
    const status = { success: "successful", failed: "failed" }[p.status as string] ?? "cancelled";
    add({ status, tx_ref: p.reference });
    if (status !== "cancelled") add({ transaction_id: String(p.id) });
  }
  return url.href;
}

/** 0.0.0.0 and :: are addresses to listen on, not ones to visit. */
function visitableHost(host: string): string {
  if (host === "0.0.0.0" || host === "::") return "localhost";
  return host.includes(":") ? `[${host}]` : host;
}

function decode(pathname: string): string {
  try {
    return decodeURIComponent(pathname);
  } catch {
    throw new HttpProblem(400, "Malformed URL");
  }
}

function parseJson(text: string): Json {
  if (text === "") return {};
  try {
    const value: unknown = JSON.parse(text);
    if (value !== null && typeof value === "object") return value as Json;
  } catch {
    // Reported below.
  }
  throw new HttpProblem(400, "Body must be a JSON object");
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    // Keep reading but store nothing, so that the client gets its answer.
    if (size <= MAX_BODY) chunks.push(chunk as Buffer);
  }
  if (size > MAX_BODY) throw new HttpProblem(413, "Body is too large");
  return Buffer.concat(chunks).toString("utf8");
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
}

function html(res: ServerResponse, status: number, body: string): void {
  res.writeHead(status, { "content-type": "text/html; charset=utf-8" }).end(body);
}
