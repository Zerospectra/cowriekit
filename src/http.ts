import { NetworkError, ProviderError } from "./errors.js";
import type { ProviderName } from "./types.js";

export interface HttpOptions {
  /** Override to point at the mock server or a sandbox. */
  baseUrl?: string;
  /** Per attempt. Default 30000. */
  timeoutMs?: number;
  /** Extra attempts for reads only. Writes are never retried. Default 2. */
  retries?: number;
  /** Replaces the global fetch, for proxies and tests. */
  fetch?: typeof globalThis.fetch;
}

export interface Json {
  [key: string]: any;
}

export interface HttpRequest {
  method: "GET" | "POST";
  path: string;
  headers?: Record<string, string>;
  query?: Record<string, string | undefined>;
  body?: unknown;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export class HttpClient {
  readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly retries: number;
  private readonly fetchImpl: typeof globalThis.fetch;

  constructor(
    private readonly provider: ProviderName,
    defaultBaseUrl: string,
    options: HttpOptions,
  ) {
    this.baseUrl = (options.baseUrl ?? defaultBaseUrl).replace(/\/+$/, "");
    this.timeoutMs = options.timeoutMs ?? 30_000;
    this.retries = options.retries ?? 2;
    this.fetchImpl = options.fetch ?? ((...args) => globalThis.fetch(...args));
  }

  async request(req: HttpRequest): Promise<Json> {
    const attempts = req.method === "GET" ? this.retries + 1 : 1;
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.once(req);
      } catch (error) {
        const retryable =
          error instanceof NetworkError ||
          (error instanceof ProviderError && (error.status === 429 || error.status >= 500));
        if (!retryable || attempt >= attempts) throw error;
        await sleep(200 * 2 ** (attempt - 1) + Math.random() * 100);
      }
    }
  }

  private async once(req: HttpRequest): Promise<Json> {
    const url = new URL(this.baseUrl + req.path);
    for (const [key, value] of Object.entries(req.query ?? {})) {
      if (value !== undefined) url.searchParams.set(key, value);
    }
    let status: number;
    let text: string;
    try {
      const response = await this.fetchImpl(url, {
        method: req.method,
        headers: {
          accept: "application/json",
          ...(req.body === undefined ? {} : { "content-type": "application/json" }),
          ...req.headers,
        },
        body: req.body === undefined ? undefined : JSON.stringify(req.body),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      status = response.status;
      text = await response.text();
    } catch (cause) {
      const timedOut = cause instanceof Error && cause.name === "TimeoutError";
      throw new NetworkError(
        this.provider,
        timedOut ? `no response within ${this.timeoutMs}ms` : "could not reach the provider",
        { cause },
      );
    }

    let json: Json | undefined;
    try {
      const parsed: unknown = JSON.parse(text);
      if (parsed !== null && typeof parsed === "object") json = parsed as Json;
    } catch {
      // Handled below: gateways often answer with HTML when they are down.
    }
    const ok = status >= 200 && status < 300;
    if (!ok || json === undefined) {
      const message = json?.message ?? json?.responseMessage ?? json?.error;
      throw new ProviderError(
        this.provider,
        // A 2xx that is not JSON tells us nothing about the outcome.
        ok ? 502 : status,
        typeof message === "string" ? message : `unexpected response (HTTP ${status})`,
        json ?? text,
      );
    }
    return json;
  }
}
