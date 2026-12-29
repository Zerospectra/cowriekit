#!/usr/bin/env node
import { parseArgs } from "node:util";
import { type MockServerOptions, startMockServer } from "./mock/index.js";

const HELP = `cowriekit: test African payment integrations offline

Usage
  cowriekit mock [--port 4010] [--host 127.0.0.1] [--webhook <url>] [--copies 1]
                 [--retries 0] [--env]
      Start the mock server and its dashboard.
      --webhook  where to send webhooks; {provider} becomes paystack,
                 flutterwave or monnify
      --copies   send each webhook this many times
      --retries  try again this many times if your app does not answer with 2xx
      --env      accept your own test keys, read from PAYSTACK_SECRET_KEY,
                 FLUTTERWAVE_SECRET_KEY, FLUTTERWAVE_WEBHOOK_SECRET,
                 MONNIFY_API_KEY, MONNIFY_SECRET_KEY and MONNIFY_CONTRACT_CODE

  cowriekit complete <reference> [--outcome success|failed|abandoned|underpaid]
      Finish a payment as if the customer had acted, and send the webhook.

  cowriekit complete-transfer <reference> [--outcome success|failed]
      Settle a pending transfer, and send the webhook.

  cowriekit resend <reference>
      Send the webhook for a finished payment or transfer again.

  cowriekit fail-next <provider> [--count 1] [--status 503]
      Make the provider's next API calls fail.

  cowriekit state
      Print every payment, transfer and webhook as JSON.

All but the first talk to a running mock server. Use --server to change its address
(default http://127.0.0.1:4010).
`;

function integer(value: string, name: string): number {
  if (!/^\d+$/.test(value)) throw new Error(`--${name} must be a whole number`);
  return Number(value);
}

/** Leaves out unset variables, so that they do not replace the defaults. */
function envCredentials(): MockServerOptions["credentials"] {
  const { env } = process;
  const pick = (names: Record<string, string>) =>
    Object.fromEntries(
      Object.entries(names).flatMap(([key, name]) => (env[name] ? [[key, env[name]]] : [])),
    );
  return {
    paystack: pick({ secretKey: "PAYSTACK_SECRET_KEY" }),
    flutterwave: pick({
      secretKey: "FLUTTERWAVE_SECRET_KEY",
      webhookSecret: "FLUTTERWAVE_WEBHOOK_SECRET",
    }),
    monnify: pick({
      apiKey: "MONNIFY_API_KEY",
      secretKey: "MONNIFY_SECRET_KEY",
      contractCode: "MONNIFY_CONTRACT_CODE",
    }),
  };
}

async function control(server: string, action: string, body?: unknown): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(
      `${server.replace(/\/+$/, "")}/__mock/${action}`,
      body === undefined
        ? {}
        : {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
          },
    );
  } catch {
    throw new Error(`No mock server at ${server}. Start one with: cowriekit mock`);
  }
  const result = (await response.json()) as { message?: string };
  if (!response.ok) throw new Error(result.message ?? `HTTP ${response.status}`);
  return result;
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      port: { type: "string", default: "4010" },
      host: { type: "string", default: "127.0.0.1" },
      webhook: { type: "string" },
      copies: { type: "string", default: "1" },
      retries: { type: "string", default: "0" },
      env: { type: "boolean" },
      server: { type: "string", default: "http://127.0.0.1:4010" },
      outcome: { type: "string", default: "success" },
      count: { type: "string", default: "1" },
      status: { type: "string", default: "503" },
      help: { type: "boolean", short: "h" },
    },
  });
  const [command, target] = positionals;
  const print = (value: unknown) => console.log(JSON.stringify(value, null, 2));

  if (values.help || !command) {
    console.log(HELP);
  } else if (command === "mock") {
    const mock = await startMockServer({
      port: integer(values.port, "port"),
      host: values.host,
      webhookUrl: values.webhook,
      webhookCopies: integer(values.copies, "copies"),
      webhookRetries: integer(values.retries, "retries"),
      credentials: values.env ? envCredentials() : undefined,
      log: (line) => console.log(line),
    });
    console.log(`Dashboard: ${mock.url}

Base URLs
  Paystack     ${mock.baseUrl("paystack")}
  Flutterwave  ${mock.baseUrl("flutterwave")}
  Monnify      ${mock.baseUrl("monnify")}

${values.env ? "Accepting the test keys in your environment." : `Test credentials\n${JSON.stringify(mock.credentials, null, 2)}`}

Webhooks: ${values.webhook ?? "off (add --webhook http://localhost:3000/webhooks/{provider})"}
`);
    const stop = () => void mock.close().then(() => process.exit(0));
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);
  } else if (command === "state") {
    print(await control(values.server, "state"));
  } else if (command === "complete" || command === "complete-transfer") {
    if (!target) throw new Error(`Usage: cowriekit ${command} <reference>`);
    print(await control(values.server, command, { reference: target, outcome: values.outcome }));
  } else if (command === "resend") {
    if (!target) throw new Error("Usage: cowriekit resend <reference>");
    print(await control(values.server, "resend", { reference: target }));
  } else if (command === "fail-next") {
    if (!target) throw new Error("Usage: cowriekit fail-next <provider>");
    print(
      await control(values.server, "fail-next", {
        provider: target,
        count: integer(values.count, "count"),
        status: integer(values.status, "status"),
      }),
    );
  } else {
    throw new Error(`Unknown command "${command}". Run cowriekit --help`);
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
