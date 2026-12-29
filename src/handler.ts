import type { IncomingMessage, ServerResponse } from "node:http";
import { ValidationError, WebhookSignatureError } from "./errors.js";
import type { HeadersLike, PaymentProvider, WebhookEvent } from "./types.js";

/**
 * Remembers which events were handled. Back it with your database so that it
 * survives restarts and is shared by every server.
 */
export interface WebhookStore {
  /**
   * Atomically claims an event.
   * - "start": nobody has it, so this caller now does
   * - "busy": another caller is working on it
   * - "done": it was handled before
   *
   * A claim should expire, so that a crash halfway does not lose the event.
   */
  begin(key: string): Promise<"start" | "busy" | "done"> | "start" | "busy" | "done";
  /** Marks a claimed event as handled. */
  finish(key: string): Promise<void> | void;
  /** Gives up a claim, so that the next delivery can try again. */
  release(key: string): Promise<void> | void;
}

export interface WebhookHandlerOptions {
  provider: PaymentProvider;
  /**
   * Your code. If it throws, the provider gets a 500 and sends the event again.
   * It can very rarely run twice (a crash after your work but before it is
   * recorded), so also guard the change itself, for example by updating an order
   * only while it is unpaid.
   */
  onEvent(event: WebhookEvent): Promise<void> | void;
  store: WebhookStore;
  /** Called for every rejected or failed delivery. Default: console.error. */
  onError?(error: unknown): void;
}

const MAX_BODY = 1_000_000;

/** Keeps events in memory. For tests and single-process apps only. */
export function memoryStore({ claimMs = 60_000, keep = 10_000 } = {}): WebhookStore {
  const done = new Set<string>();
  const claims = new Map<string, number>();
  return {
    begin(key) {
      if (done.has(key)) return "done";
      if ((claims.get(key) ?? 0) > Date.now()) return "busy";
      claims.set(key, Date.now() + claimMs);
      return "start";
    },
    finish(key) {
      claims.delete(key);
      done.add(key);
      // Sets keep insertion order, so the first key is the oldest.
      if (done.size > keep) done.delete(done.values().next().value as string);
    },
    release(key) {
      claims.delete(key);
    },
  };
}

async function handle(
  options: WebhookHandlerOptions,
  body: string | Uint8Array,
  headers: HeadersLike,
): Promise<number> {
  const report = options.onError ?? ((error: unknown) => console.error(error));
  let event: WebhookEvent;
  try {
    event = options.provider.parseWebhook(body, headers);
  } catch (error) {
    report(error);
    if (error instanceof WebhookSignatureError) return 401;
    return error instanceof ValidationError ? 400 : 500;
  }
  let claimed = false;
  try {
    const state = await options.store.begin(event.idempotencyKey);
    if (state === "done") return 200;
    // Not a 200: if the other attempt fails, the provider must try again.
    if (state === "busy") return 409;
    claimed = true;
    await options.onEvent(event);
    await options.store.finish(event.idempotencyKey);
    return 200;
  } catch (error) {
    report(error);
    if (claimed) {
      try {
        await options.store.release(event.idempotencyKey);
      } catch (releaseError) {
        report(releaseError);
      }
    }
    return 500;
  }
}

/** For frameworks with web-standard requests: Next.js, Hono, Remix, Bun, Deno. */
export function webhookHandler(
  options: WebhookHandlerOptions,
): (request: Request) => Promise<Response> {
  return async (request) => {
    const body = new Uint8Array(await request.arrayBuffer());
    const status = body.length > MAX_BODY ? 413 : await handle(options, body, request.headers);
    return new Response(null, { status });
  };
}

/** For Express, Fastify's raw request and node:http. Mount it before any body parser. */
export function nodeWebhookHandler(
  options: WebhookHandlerOptions,
): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  return async (req, res) => {
    let status: number;
    try {
      const body = await readRaw(req);
      status = body === undefined ? 413 : await handle(options, body, req.headers);
    } catch (error) {
      (options.onError ?? ((e: unknown) => console.error(e)))(error);
      status = 500;
    }
    res.writeHead(status, status === 413 ? { connection: "close" } : {}).end();
  };
}

async function readRaw(req: IncomingMessage): Promise<Uint8Array | undefined> {
  const parsed = (req as { body?: unknown }).body;
  if (parsed instanceof Uint8Array) return parsed;
  if (req.readableEnded) {
    throw new ValidationError(
      "Another body parser already read this request. Mount the webhook route before express.json().",
    );
  }
  const chunks: Buffer[] = [];
  let size = 0;
  // Leaving the loop early must not destroy the connection before we answer.
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY) return undefined;
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}
