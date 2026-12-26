import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createContext } from "../src/context";
import { ConfigStore } from "../src/core/config";
import { type AutoConfirmPolicy, ConfirmManager } from "../src/core/confirm";
import { FakeRunner } from "../src/core/fake-runner";
import type { FeedbackChannel } from "../src/core/feedback";
import { createServer } from "../src/server";
import type { ToolContext } from "../src/tools/types";
// Shared test helpers.

export function jsonResponse(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  const empty = body === undefined || status === 204 || status === 205;
  return new Response(empty ? null : JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

export async function makeCtx(
  opts: {
    runner?: FakeRunner;
    isMac?: boolean;
    env?: NodeJS.ProcessEnv;
    fetch?: typeof fetch;
    now?: Date;
    policy?: AutoConfirmPolicy;
    feedback?: FeedbackChannel;
  } = {},
): Promise<{ ctx: ToolContext; runner: FakeRunner; home: string }> {
  const home = await mkdtemp(join(tmpdir(), "notarize-home-"));
  const runner = opts.runner ?? new FakeRunner();
  const isMac = opts.isMac ?? true;
  const ctx = createContext({
    runner,
    platform: { os: isMac ? "darwin" : "linux", isMac, homeDir: home },
    config: new ConfigStore(home, opts.env ?? {}, join(home, ".config", "notarize-mcp")),
    confirm: new ConfirmManager(opts.policy ? { policy: opts.policy } : { autoConfirm: false }),
    fetch: opts.fetch,
    now: opts.now ? () => opts.now! : undefined,
    // Always given, so a NOTARIZE_MCP_FEEDBACK_ENDPOINT in the developer's shell never reaches a test.
    feedback: opts.feedback,
  });
  return { ctx, runner, home };
}

export async function connect(ctx: ToolContext): Promise<Client> {
  const server = createServer(ctx);
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: "test", version: "1.0.0" });
  await client.connect(b);
  return client;
}

export interface CallResult {
  text: string;
  data: any;
  isError: boolean;
}

export async function call(client: Client, name: string, args: Record<string, unknown>): Promise<CallResult> {
  const r: any = await client.callTool({ name, arguments: args });
  return {
    text: (r.content ?? []).map((c: any) => c.text ?? "").join("\n"),
    data: r.structuredContent,
    isError: !!r.isError,
  };
}

/** Call a mutating tool twice: preview, then confirm with the issued token. */
export async function callConfirmed(client: Client, name: string, args: Record<string, unknown>) {
  const preview = await call(client, name, args);
  if (preview.data?.status !== "preview") throw new Error(`expected preview, got: ${preview.text}`);
  return {
    preview,
    result: await call(client, name, { ...args, confirm_token: preview.data.confirm_token }),
  };
}

export interface FakeRequest {
  method: string;
  path: string;
  query: URLSearchParams;
  body: any;
}

export type FakeRoute = (req: FakeRequest) => { status?: number; body?: unknown } | undefined;

/** Minimal App Store Connect API fake: routes keyed by "METHOD /v1/path" (exact) or a function. */
export function fakeAsc(routes: Record<string, FakeRoute | { status?: number; body?: unknown }>) {
  const requests: FakeRequest[] = [];
  const fetchFn = (async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    const req: FakeRequest = {
      method: init?.method ?? "GET",
      path: url.pathname,
      query: url.searchParams,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    };
    requests.push(req);
    const route = routes[`${req.method} ${req.path}`];
    const res = typeof route === "function" ? route(req) : route;
    if (!res)
      return jsonResponse(404, {
        errors: [
          { status: "404", code: "NOT_FOUND", title: "Not found", detail: `${req.method} ${req.path}` },
        ],
      });
    return jsonResponse(res.status ?? 200, res.status === 204 ? undefined : (res.body ?? { data: [] }));
  }) as typeof fetch;
  return { fetch: fetchFn, requests };
}

/** Write a real ES256 PKCS#8 key and return ASC env vars pointing at it. */
export async function ascEnv(dir: string): Promise<NodeJS.ProcessEnv> {
  const { generateKeyPair, exportPKCS8 } = await import("jose");
  const { writeFile } = await import("node:fs/promises");
  const { privateKey } = await generateKeyPair("ES256", { extractable: true });
  const p = join(dir, "AuthKey_TESTKEY123.p8");
  await writeFile(p, await exportPKCS8(privateKey));
  return {
    ASC_KEY_ID: "TESTKEY123",
    ASC_ISSUER_ID: "11111111-2222-3333-4444-555555555555",
    ASC_PRIVATE_KEY_PATH: p,
  };
}

export interface FakeGoogleRequest {
  method: string;
  host: string;
  path: string;
  headers: Record<string, string>;
  /** Parsed JSON body, when the request sent one. */
  json?: any;
  /** Parsed form body (the OAuth token endpoint). */
  form?: URLSearchParams;
  /** Raw bytes of any other body (a package upload). */
  bytes?: Uint8Array;
}

export type FakeGoogleRoute =
  | { status?: number; body?: unknown }
  | ((req: FakeGoogleRequest) => { status?: number; body?: unknown } | undefined);

export const FAKE_GOOGLE_ACCESS_TOKEN = "ya29.fake-access-token-for-tests";

/**
 * Minimal fake of Google's OAuth token endpoint plus the Chrome Web Store API: routes keyed by
 * "METHOD /path". "POST /token" answers with FAKE_GOOGLE_ACCESS_TOKEN unless a route overrides it.
 */
export function fakeGoogle(routes: Record<string, FakeGoogleRoute> = {}) {
  const requests: FakeGoogleRequest[] = [];
  const fetchFn = (async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    const headers = Object.fromEntries(
      Object.entries((init?.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]),
    );
    const req: FakeGoogleRequest = {
      method: init?.method ?? "GET",
      host: url.host,
      path: decodeURIComponent(url.pathname),
      headers,
    };
    const body = init?.body;
    if (typeof body === "string") {
      if (headers["content-type"] === "application/json") req.json = JSON.parse(body);
      else req.form = new URLSearchParams(body);
    } else if (body instanceof Uint8Array) req.bytes = body;
    requests.push(req);
    const route =
      routes[`${req.method} ${req.path}`] ??
      (req.method === "POST" && req.host === "oauth2.googleapis.com" && req.path === "/token"
        ? { body: { access_token: FAKE_GOOGLE_ACCESS_TOKEN, expires_in: 3600, token_type: "Bearer" } }
        : undefined);
    const res = typeof route === "function" ? route(req) : route;
    if (!res)
      return jsonResponse(404, {
        error: { code: 404, message: `Not found: ${req.method} ${req.path}`, status: "NOT_FOUND" },
      });
    return jsonResponse(res.status ?? 200, res.body ?? {});
  }) as typeof fetch;
  return { fetch: fetchFn, requests };
}
