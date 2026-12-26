import { importPKCS8, SignJWT } from "jose";
import { ToolError } from "../core/result";

/**
 * Chrome Web Store API v2 (chromewebstore.googleapis.com), as documented at
 * developer.chrome.com/docs/webstore/using-api and in the service's discovery document.
 *
 * v2 addresses an item as publishers/PUBLISHER_ID/items/EXTENSION_ID, cannot create items, and
 * publishes with whatever visibility the Developer Dashboard holds: the v1.1 `publishTarget`
 * (default / trustedTesters) is gone. v1.1 itself is being shut down (final date 2027-06-30).
 */

export const CWS_BASE_URL = "https://chromewebstore.googleapis.com";
export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
export const CWS_SCOPE = "https://www.googleapis.com/auth/chromewebstore";

export type CwsCredentials =
  | { kind: "service-account"; clientEmail: string; privateKeyPem: string }
  | { kind: "refresh-token"; clientId: string; clientSecret: string; refreshToken: string };

/** Exchanges the configured credentials for a short-lived access token and caches it. */
export class GoogleTokenProvider {
  private cached?: { token: string; exp: number };

  constructor(
    private readonly creds: CwsCredentials,
    private readonly fetchFn: typeof fetch,
    private readonly now: () => number = Date.now,
  ) {}

  async token(): Promise<string> {
    const nowSec = Math.floor(this.now() / 1000);
    if (this.cached && this.cached.exp - 60 > nowSec) return this.cached.token;
    const form = new URLSearchParams();
    if (this.creds.kind === "service-account") {
      let key: CryptoKey;
      try {
        key = await importPKCS8(this.creds.privateKeyPem.trim(), "RS256");
      } catch {
        throw new ToolError(
          "Chrome Web Store credentials: the service account key file has no usable private_key.",
          {
            hint: "Use the JSON key exactly as downloaded from Google Cloud (IAM → Service accounts → Keys → Add key → JSON).",
          },
        );
      }
      const assertion = await new SignJWT({ scope: CWS_SCOPE })
        .setProtectedHeader({ alg: "RS256", typ: "JWT" })
        .setIssuer(this.creds.clientEmail)
        .setAudience(GOOGLE_TOKEN_URL)
        .setIssuedAt(nowSec)
        .setExpirationTime(nowSec + 3600)
        .sign(key);
      form.set("grant_type", "urn:ietf:params:oauth:grant-type:jwt-bearer");
      form.set("assertion", assertion);
    } else {
      form.set("grant_type", "refresh_token");
      form.set("client_id", this.creds.clientId);
      form.set("client_secret", this.creds.clientSecret);
      form.set("refresh_token", this.creds.refreshToken);
    }
    const res = await this.fetchFn(GOOGLE_TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: form.toString(),
    });
    const text = await res.text();
    let body: any;
    try {
      body = text ? JSON.parse(text) : {};
    } catch {
      body = {};
    }
    if (!res.ok || typeof body.access_token !== "string") {
      // Google's token errors are {error, error_description}; neither echoes a credential.
      const code = typeof body.error === "string" ? body.error : `HTTP ${res.status}`;
      const detail = typeof body.error_description === "string" ? `: ${body.error_description}` : "";
      throw new ToolError(`Google OAuth token request failed (${res.status}): ${code}${detail}`, {
        hint: explainTokenError(code, this.creds.kind),
        data: { status: res.status, error: code },
      });
    }
    const lifetime = typeof body.expires_in === "number" ? body.expires_in : 3600;
    this.cached = { token: body.access_token, exp: nowSec + lifetime };
    return body.access_token;
  }
}

export function explainTokenError(code: string, kind: CwsCredentials["kind"]): string | undefined {
  if (code === "invalid_grant")
    return kind === "refresh-token"
      ? "The refresh token is expired or revoked. A Google Cloud project whose OAuth consent screen is External with publishing status Testing issues refresh tokens that expire after 7 days: publish the consent screen (In production) or switch to a service account, then create a new refresh token."
      : "Google rejected the signed assertion: check this machine's clock, and that the service account key has not been deleted in Google Cloud.";
  if (code === "invalid_client")
    return "The OAuth client ID or client secret is wrong, or the client was deleted (Google Cloud → APIs & Services → Credentials).";
  if (code === "unauthorized_client")
    return "This OAuth client may not use this grant. Create the refresh token with the same client ID and secret you configured here.";
  return undefined;
}

export interface CwsErrorDetail {
  reason?: string;
  violations: { type?: string; field?: string; reason?: string; description?: string }[];
  links: { description?: string; url?: string }[];
}

/** Pull the ErrorInfo reason, violations and help links out of an AIP-193 error body. */
export function cwsErrorDetail(body: any): CwsErrorDetail {
  const out: CwsErrorDetail = { violations: [], links: [] };
  for (const d of Array.isArray(body?.error?.details) ? body.error.details : []) {
    const type = String(d?.["@type"] ?? "");
    if (type.endsWith("google.rpc.ErrorInfo")) out.reason ??= d.reason;
    else if (type.endsWith("google.rpc.PreconditionFailure")) out.violations.push(...(d.violations ?? []));
    else if (type.endsWith("google.rpc.BadRequest")) out.violations.push(...(d.fieldViolations ?? []));
    else if (type.endsWith("google.rpc.Help")) out.links.push(...(d.links ?? []));
  }
  return out;
}

export class ChromeWebStoreApiError extends ToolError {
  constructor(
    readonly status: number,
    readonly detail: CwsErrorDetail,
    message: string,
    method: string,
    path: string,
  ) {
    const violations = detail.violations
      .map((v) => `${v.reason ?? v.type ?? "violation"}${v.description ? `: ${v.description}` : ""}`)
      .join("; ");
    super(
      `Chrome Web Store API ${method} ${path} failed (${status}${detail.reason ? ` ${detail.reason}` : ""}): ${message}${violations ? ` [${violations}]` : ""}`,
      { hint: explainCwsError(status, detail), data: { status, ...detail } },
    );
    this.name = "ChromeWebStoreApiError";
  }
}

export function explainCwsError(status: number, detail: CwsErrorDetail): string | undefined {
  const types = detail.violations.map((v) => v.type ?? v.reason ?? "");
  if (detail.reason === "PUBLISHER_CONDITION_NOT_MET")
    return types.includes("NO_TWO_FACTOR_AUTH")
      ? "The publisher's Google Account needs 2-Step Verification before it can publish: https://myaccount.google.com/signinoptions/two-step-verification"
      : "The publisher account is missing something the Web Store requires. Open the Developer Dashboard (Account / Publisher settings) and resolve what it lists.";
  if (detail.reason === "INVALID_PACKAGE")
    return "The Web Store rejected the package. Run chrome_extension_inspect target=web-store on the zip: manifest.json must be at the root and parse, and the version must be higher than the one already uploaded.";
  if (detail.reason === "NOT_UPDATEABLE")
    return "The item cannot take this change in its current state. Google's documentation lists the reason without explaining it; check chrome_web_store action=status for a submission that is still in review, and the dashboard for a takedown.";
  if (status === 401)
    return "The access token was refused. Check the credentials with chrome_web_store action=auth_status and that the Chrome Web Store API is enabled in the Google Cloud project.";
  if (status === 403)
    return "This account may not manage the item. The OAuth user must own or belong to the publisher; a service account must be added in the Developer Dashboard's Account section (one per publisher), and the Chrome Web Store API must be enabled in its Google Cloud project.";
  if (status === 404)
    return "No such item for this publisher. Check the publisher ID (a UUID from the Developer Dashboard's Publisher settings) and the item's extension ID. The API cannot create items: upload the first version in the dashboard.";
  if (status === 429) return "Rate limited by the Chrome Web Store API. Wait and retry.";
  if (status >= 500) return "The Chrome Web Store API had an error; retry shortly.";
  return undefined;
}

export const ITEM_STATES = [
  "PENDING_REVIEW",
  "STAGED",
  "PUBLISHED",
  "PUBLISHED_TO_TESTERS",
  "REJECTED",
  "CANCELLED",
] as const;

export interface CwsRevisionStatus {
  state?: string;
  distributionChannels?: { crxVersion?: string; deployPercentage?: number }[];
}

export interface CwsItemStatus {
  name?: string;
  itemId?: string;
  publicKey?: string;
  publishedItemRevisionStatus?: CwsRevisionStatus;
  submittedItemRevisionStatus?: CwsRevisionStatus;
  lastAsyncUploadState?: string;
  takenDown?: boolean;
  warned?: boolean;
}

export interface CwsUploadResult {
  name?: string;
  itemId?: string;
  crxVersion?: string;
  uploadState?: string;
}

export interface CwsPublishResult {
  name?: string;
  itemId?: string;
  state?: string;
  warningInfo?: unknown;
}

export interface CwsPublishRequest {
  publishType?: "DEFAULT_PUBLISH" | "STAGED_PUBLISH";
  skipReview?: boolean;
  blockOnWarnings?: boolean;
  deployInfos?: { deployPercentage: number }[];
}

export interface ChromeWebStoreClientOptions {
  tokens: { token(): Promise<string> };
  publisherId: string;
  fetch?: typeof fetch;
  baseUrl?: string;
  maxRetries?: number;
  sleep?: (ms: number) => Promise<void>;
}

export class ChromeWebStoreClient {
  private readonly fetchFn: typeof fetch;
  private readonly baseUrl: string;
  private readonly maxRetries: number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(private readonly opts: ChromeWebStoreClientOptions) {
    this.fetchFn = opts.fetch ?? fetch;
    this.baseUrl = opts.baseUrl ?? CWS_BASE_URL;
    this.maxRetries = opts.maxRetries ?? 2;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  get publisherId(): string {
    return this.opts.publisherId;
  }

  itemName(itemId: string): string {
    return `publishers/${encodeURIComponent(this.opts.publisherId)}/items/${encodeURIComponent(itemId)}`;
  }

  private async request<T>(
    method: "GET" | "POST",
    path: string,
    init: { json?: unknown; body?: Uint8Array; headers?: Record<string, string> } = {},
  ): Promise<T> {
    const url = `${this.baseUrl}${path}`;
    for (let attempt = 0; ; attempt++) {
      const token = await this.opts.tokens.token();
      const res = await this.fetchFn(url, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/json",
          ...(init.json !== undefined ? { "Content-Type": "application/json" } : {}),
          ...init.headers,
        },
        body: init.json !== undefined ? JSON.stringify(init.json) : (init.body as RequestInit["body"]),
      });
      const text = await res.text();
      let body: any;
      try {
        body = text ? JSON.parse(text) : {};
      } catch {
        body = undefined;
      }
      if (res.ok) return (body ?? {}) as T;
      // Only reads are retried: repeating an upload or a publish could submit twice.
      if (method === "GET" && (res.status === 429 || res.status >= 500) && attempt < this.maxRetries) {
        await this.sleep(1000 * 2 ** attempt);
        continue;
      }
      const message =
        typeof body?.error?.message === "string"
          ? body.error.message
          : text.slice(0, 300) || `HTTP ${res.status}`;
      throw new ChromeWebStoreApiError(res.status, cwsErrorDetail(body), message, method, path);
    }
  }

  fetchStatus(itemId: string): Promise<CwsItemStatus> {
    return this.request("GET", `/v2/${this.itemName(itemId)}:fetchStatus`);
  }

  /** Upload a package to an existing item. The body is the file itself; a CRX needs two extra headers. */
  upload(itemId: string, bytes: Uint8Array, crxFileName?: string): Promise<CwsUploadResult> {
    return this.request("POST", `/upload/v2/${this.itemName(itemId)}:upload`, {
      body: bytes,
      // A zip goes up with no extra headers, as in Google's own curl example.
      headers: crxFileName
        ? { "X-Goog-Upload-Protocol": "raw", "X-Goog-Upload-File-Name": crxFileName }
        : undefined,
    });
  }

  publish(itemId: string, body: CwsPublishRequest): Promise<CwsPublishResult> {
    return this.request("POST", `/v2/${this.itemName(itemId)}:publish`, { json: body });
  }
}
