import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { basename, extname } from "node:path";
import { z } from "zod";
import { analyzeExtension } from "../chrome/analyze";
import {
  extensionIdFromPublicKeyDer,
  isExtensionId,
  publicKeyDerFromManifestKey,
} from "../chrome/extension-id";
import { extensionSourceFromArchive } from "../chrome/source";
import {
  ChromeWebStoreClient,
  type CwsItemStatus,
  type CwsPublishRequest,
  type CwsRevisionStatus,
  GoogleTokenProvider,
} from "../chrome/webstore";
import { CWS_ENV, expandHome, type ResolvedChromeWebStore } from "../core/config";
import { FOREGROUND_SECONDS } from "../core/jobs";
import { compareVersions } from "../core/platform";
import { ToolError } from "../core/result";
import { detachedOutput } from "./detached";
import { formatFindings, pathExists, resolveUserPath } from "./shared";
import { defineTool, type ToolContext, withConfirmation } from "./types";

const MAX_PACKAGE_BYTES = 2 * 1024 * 1024 * 1024;
const UPLOAD_POLL_MS = 5000;
const UPLOAD_POLL_LIMIT_MS = 30 * 60 * 1000;

const VISIBILITY_NOTE =
  "The API cannot choose who sees the item. It publishes with the visibility saved in the Developer Dashboard (Public, Unlisted, or Private to trusted testers or a group); to change it, edit the item and publish once in the dashboard. All three go through the same review.";

function tokenProvider(ctx: ToolContext, resolved: ResolvedChromeWebStore): GoogleTokenProvider {
  const { auth } = resolved;
  return new GoogleTokenProvider(
    auth.kind === "service-account"
      ? { kind: "service-account", clientEmail: auth.clientEmail, privateKeyPem: auth.privateKeyPem }
      : auth,
    ctx.fetch,
    () => ctx.now().getTime(),
  );
}

async function storeClient(ctx: ToolContext, profile: string | undefined, itemArg: string | undefined) {
  const resolved = await ctx.config.resolveChromeWebStore(profile);
  const itemId = itemArg ?? resolved.itemId;
  if (!itemId)
    throw new ToolError("No Chrome Web Store item given.", {
      hint: `Pass item_id (the extension's 32-letter ID from its Web Store URL or dashboard), save one with chrome_web_store action=configure, or set ${CWS_ENV.itemId}.`,
    });
  if (!isExtensionId(itemId))
    throw new ToolError(`"${itemId}" is not a Chrome Web Store item ID (32 letters a–p).`);
  const client = new ChromeWebStoreClient({
    tokens: tokenProvider(ctx, resolved),
    publisherId: resolved.publisherId,
    fetch: ctx.fetch,
  });
  return { client, itemId, resolved };
}

function revision(r: CwsRevisionStatus | undefined): string {
  if (!r?.state) return "none";
  const channels = (r.distributionChannels ?? [])
    .map(
      (c) => `${c.crxVersion ?? "?"}${c.deployPercentage !== undefined ? ` at ${c.deployPercentage}%` : ""}`,
    )
    .join(", ");
  return `${r.state}${channels ? ` (version ${channels})` : ""}`;
}

function versionsOf(r: CwsRevisionStatus | undefined): string[] {
  return (r?.distributionChannels ?? []).map((c) => c.crxVersion).filter((v): v is string => !!v);
}

function describeStatus(itemId: string, s: CwsItemStatus): string {
  return [
    `Item ${itemId}`,
    `Published: ${revision(s.publishedItemRevisionStatus)}`,
    `Submitted: ${revision(s.submittedItemRevisionStatus)}`,
    ...(s.lastAsyncUploadState && s.lastAsyncUploadState !== "NOT_FOUND"
      ? [`Last upload: ${s.lastAsyncUploadState}`]
      : []),
    ...(s.takenDown ? ["TAKEN DOWN for a policy violation: see the Developer Dashboard."] : []),
    ...(s.warned
      ? ["WARNED for a policy violation; it will be taken down if not resolved: see the Developer Dashboard."]
      : []),
  ].join("\n");
}

/** A value that is a secret rather than the name of the variable holding it must never be stored or echoed. */
function envName(arg: string | undefined, what: string): string | undefined {
  if (arg === undefined) return undefined;
  if (!/^[A-Za-z_][A-Za-z0-9_]{0,99}$/.test(arg))
    throw new ToolError(`${what} takes the NAME of an environment variable, not its value.`, {
      hint: `Export the value where the MCP server starts (for example in ~/.zshrc) and pass only the variable's name, such as ${CWS_ENV.clientSecret}. If a secret was pasted into this conversation, rotate it.`,
    });
  return arg;
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}

export const chromeWebStoreTool = defineTool({
  name: "chrome_web_store",
  title: "Chrome Web Store API: item status, upload a package, publish",
  description: `Drives the Chrome Web Store API v2 for an item that already exists (the API cannot create one: upload the first version in the Developer Dashboard). action=status: the item's published and submitted revisions (PENDING_REVIEW, STAGED, PUBLISHED, PUBLISHED_TO_TESTERS, REJECTED, CANCELLED) with their versions and rollout percentage, the last upload's state, takedown and warning flags, and the store's public key as the \`key\` string that gives an unpacked build the same ID. action=upload (confirm): send a .zip (or .crx) as the item's new draft package; the version in its manifest must be higher than the last upload. Large or slow uploads continue as a background job with a Monitor command. Uploading does not publish. action=publish (confirm): submit the draft for review; once approved it is published at once (publish_type=default) or held as STAGED until published again (publish_type=staged). ${VISIBILITY_NOTE} The v1.1 API's publishTarget=trustedTesters no longer exists in v2, and v1.1 shuts down on 2027-06-30, so this tool does not use it. Review usually takes a few days and can take weeks; broad host permissions and sensitive permissions lengthen it. action=auth_status: which publisher, item and credential source are configured, with no network call and no secret values. action=configure (confirm): check the credentials and save a profile in ~/.config/notarize-mcp/chrome-web-store.json (0600) holding the publisher ID, an optional default item, and either the PATH of a service account JSON key or the NAMES of the environment variables with the OAuth client ID, client secret and refresh token (defaults ${CWS_ENV.clientId}, ${CWS_ENV.clientSecret}, ${CWS_ENV.refreshToken}). Secret values are never accepted as arguments or stored. Without a profile, ${CWS_ENV.publisherId}, ${CWS_ENV.itemId} and ${CWS_ENV.serviceAccountKeyPath} are read from the environment. A service account must be added in the dashboard's Account section (one per publisher) and gets the whole publisher.`,
  mutating: true,
  input: {
    action: z.enum(["status", "upload", "publish", "auth_status", "configure"]),
    profile: z
      .string()
      .optional()
      .describe(
        "Chrome Web Store profile name from chrome_web_store configure (defaults to env vars / the default profile).",
      ),
    item_id: z
      .string()
      .optional()
      .describe(
        "The item's extension ID (32 letters). Defaults to the profile's item. configure: saved as the default item.",
      ),
    path: z
      .string()
      .optional()
      .describe("upload: the .zip from chrome_extension_package action=zip (or a .crx)."),
    publish_type: z
      .enum(["default", "staged"])
      .optional()
      .describe(
        "publish: default = go live as soon as review passes; staged = hold the approved version until you publish again.",
      ),
    skip_review: z
      .boolean()
      .optional()
      .describe(
        "publish: ask to skip review. The API checks whether the change qualifies and fails if it needs review.",
      ),
    deploy_percentage: z
      .number()
      .int()
      .min(0)
      .max(100)
      .optional()
      .describe("publish: initial rollout percentage (default: the value saved in the dashboard)."),
    max_wait_seconds: z
      .number()
      .int()
      .min(1)
      .max(3600)
      .optional()
      .describe("upload: foreground wait before handing off to a background job (default 90)."),
    profile_name: z.string().optional().describe("configure: profile name to save (default 'default')."),
    publisher_id: z
      .string()
      .optional()
      .describe("configure: publisher ID, the UUID shown in the Developer Dashboard's Publisher settings."),
    service_account_key_path: z
      .string()
      .optional()
      .describe("configure: path to the service account's JSON key file. Only the path is stored."),
    client_id_env: z
      .string()
      .optional()
      .describe(`configure: NAME of the env var holding the OAuth client ID (default ${CWS_ENV.clientId}).`),
    client_secret_env: z
      .string()
      .optional()
      .describe(
        `configure: NAME of the env var holding the OAuth client secret (default ${CWS_ENV.clientSecret}).`,
      ),
    refresh_token_env: z
      .string()
      .optional()
      .describe(
        `configure: NAME of the env var holding the OAuth refresh token (default ${CWS_ENV.refreshToken}).`,
      ),
    make_default: z.boolean().optional().describe("configure: make this the default profile (default true)."),
  },
  async handler(args, ctx, extra) {
    if (args.action === "auth_status") {
      const cfg = await ctx.config.loadChromeWebStore();
      const d = await ctx.config.describeChromeWebStore(args.profile);
      const keyExists =
        !!d.serviceAccountKeyPath &&
        (await pathExists(expandHome(d.serviceAccountKeyPath, ctx.platform.homeDir)));
      const credentials = d.serviceAccountKeyPath
        ? `service account key at ${d.serviceAccountKeyPath}${keyExists ? "" : " (FILE NOT FOUND)"}`
        : `OAuth refresh token from ${d.env.clientId} (${d.envSet.clientId ? "set" : "NOT SET"}), ${d.env.clientSecret} (${d.envSet.clientSecret ? "set" : "NOT SET"}), ${d.env.refreshToken} (${d.envSet.refreshToken ? "set" : "NOT SET"})`;
      const ready =
        !!d.publisherId && (d.serviceAccountKeyPath ? keyExists : Object.values(d.envSet).every(Boolean));
      return {
        summary: `Publisher: ${d.publisherId ?? "not configured"} (source: ${d.source})\nDefault item: ${d.itemId ?? "none"}\nCredentials: ${credentials}\nSaved profiles: ${Object.keys(cfg.profiles).join(", ") || "(none)"}${cfg.defaultProfile ? ` (default: ${cfg.defaultProfile})` : ""}`,
        data: {
          ready,
          publisherId: d.publisherId,
          itemId: d.itemId,
          source: d.source,
          profileName: d.profileName,
          serviceAccountKeyPath: d.serviceAccountKeyPath,
          envNames: d.env,
          envSet: d.envSet,
          profiles: cfg.profiles,
          defaultProfile: cfg.defaultProfile,
          configPath: ctx.config.chromeWebStorePath,
        },
        next_steps: ready
          ? ["chrome_web_store action=status"]
          : [
              "chrome_web_store action=configure publisher_id=… service_account_key_path=… (or the three *_env names)",
            ],
      };
    }

    if (args.action === "configure") {
      if (!args.publisher_id) throw new ToolError("publisher_id is required.");
      if (args.item_id && !isExtensionId(args.item_id))
        throw new ToolError(`"${args.item_id}" is not a Chrome Web Store item ID (32 letters a–p).`);
      const name = args.profile_name ?? "default";
      const keyPath = args.service_account_key_path
        ? await resolveUserPath(ctx, args.service_account_key_path)
        : undefined;
      const profile = {
        publisherId: args.publisher_id,
        itemId: args.item_id,
        serviceAccountKeyPath: keyPath,
        clientIdEnv: envName(args.client_id_env, "client_id_env"),
        clientSecretEnv: envName(args.client_secret_env, "client_secret_env"),
        refreshTokenEnv: envName(args.refresh_token_env, "refresh_token_env"),
      };
      return withConfirmation(
        ctx,
        extra,
        args,
        () => ({
          title: `Save Chrome Web Store profile "${name}" for publisher ${args.publisher_id}`,
          steps: [
            {
              description: keyPath
                ? `Request an access token from Google with the service account key at ${keyPath}`
                : `Request an access token from Google with the OAuth values in ${profile.clientIdEnv ?? CWS_ENV.clientId}, ${profile.clientSecretEnv ?? CWS_ENV.clientSecret} and ${profile.refreshTokenEnv ?? CWS_ENV.refreshToken}`,
            },
            ...(args.item_id
              ? [{ description: `Read item ${args.item_id} (fetchStatus) to check access` }]
              : []),
            {
              description: `Write profile "${name}" to ${ctx.config.chromeWebStorePath} (mode 0600; identifiers and ${keyPath ? "the key file's path" : "env var names"}, no secret)`,
            },
          ],
        }),
        async () => {
          const resolved = await ctx.config.resolveChromeWebStore(name, profile);
          const tokens = tokenProvider(ctx, resolved);
          await tokens.token();
          let status: CwsItemStatus | undefined;
          if (args.item_id)
            status = await new ChromeWebStoreClient({
              tokens,
              publisherId: resolved.publisherId,
              fetch: ctx.fetch,
            }).fetchStatus(args.item_id);
          await ctx.config.saveChromeWebStoreProfile(name, profile, args.make_default ?? true);
          return {
            summary: `Credentials work (${resolved.source}). Saved profile "${name}".${status ? `\n${describeStatus(args.item_id!, status)}` : ""}`,
            data: { profile: name, configPath: ctx.config.chromeWebStorePath, source: resolved.source },
            next_steps: ["chrome_web_store action=status"],
          };
        },
      );
    }

    const { client, itemId, resolved } = await storeClient(ctx, args.profile, args.item_id);

    if (args.action === "status") {
      const status = await client.fetchStatus(itemId);
      let keyId: string | undefined;
      try {
        if (status.publicKey)
          keyId = extensionIdFromPublicKeyDer(publicKeyDerFromManifestKey(status.publicKey));
      } catch {
        keyId = undefined;
      }
      const pending = status.submittedItemRevisionStatus?.state === "PENDING_REVIEW";
      return {
        summary: `${describeStatus(itemId, status)}${keyId && keyId !== itemId ? `\nNote: the returned public key gives ID ${keyId}, not ${itemId}.` : ""}`,
        data: {
          item_id: itemId,
          publisher_id: client.publisherId,
          credentials: resolved.source,
          published: status.publishedItemRevisionStatus,
          submitted: status.submittedItemRevisionStatus,
          last_upload_state: status.lastAsyncUploadState,
          taken_down: !!status.takenDown,
          warned: !!status.warned,
          manifest_key: status.publicKey,
        },
        next_steps: pending
          ? ["In review. Check again later; review usually takes a few days and can take weeks."]
          : [
              "chrome_extension_package action=zip path=<folder>, then chrome_web_store action=upload path=<zip>",
              'Put "key": "<manifest_key>" in a development manifest to load the folder unpacked with the store\'s ID',
            ],
      };
    }

    // Bind defaults as well as explicit arguments to the approved destination.
    const destination = { ...args, publisherId: client.publisherId, itemId };
    if (args.action === "upload") {
      if (!args.path) throw new ToolError("path is required: the .zip to upload.");
      const file = await resolveUserPath(ctx, args.path);
      const ext = extname(file).toLowerCase();
      if (ext !== ".zip" && ext !== ".crx")
        throw new ToolError("chrome_web_store upload expects a .zip or .crx.", {
          hint: "Build one with chrome_extension_package action=zip path=<extension folder>.",
        });
      const size = (await stat(file)).size;
      if (size > MAX_PACKAGE_BYTES)
        throw new ToolError("The package is over the Chrome Web Store's 2 GB limit.");
      const bytes = await readFile(file);
      const digest = createHash("sha256").update(bytes).digest("hex");
      const src = await extensionSourceFromArchive(file, bytes);
      const report = await analyzeExtension(src, "web-store");
      const errors = report.findings.filter((f) => f.severity === "error");
      if (errors.length)
        throw new ToolError(`This package would be rejected:\n${formatFindings(errors)}`, {
          data: { findings: report.findings },
          next_steps: [
            `chrome_extension_inspect action=inspect path=${JSON.stringify(args.path)} target=web-store`,
          ],
        });
      return withConfirmation(
        ctx,
        extra,
        { ...destination, digest },
        async () => {
          const warnings = report.findings.filter((f) => f.severity === "warning").map((f) => f.message);
          // Best effort: tell the user now when the version will not be accepted.
          try {
            const current = await client.fetchStatus(itemId);
            const known = [
              ...versionsOf(current.publishedItemRevisionStatus),
              ...versionsOf(current.submittedItemRevisionStatus),
            ];
            const highest = known.sort(compareVersions).at(-1);
            if (highest && report.version && compareVersions(report.version, highest) <= 0)
              warnings.unshift(
                `The package is version ${report.version} and the item already has ${highest}. The upload fails unless the manifest version is higher.`,
              );
            if (current.submittedItemRevisionStatus?.state === "PENDING_REVIEW")
              warnings.unshift(
                "A submission is in review. Uploading replaces the draft, not the submission under review.",
              );
          } catch (e) {
            warnings.push(
              `Could not read the item's current status first: ${(e as Error).message.split("\n")[0]}`,
            );
          }
          return {
            title: `Upload ${basename(file)} (${report.name ?? "?"} ${report.version ?? "?"}) to Chrome Web Store item ${itemId}`,
            steps: [
              {
                description: `POST the ${Math.round(size / 1024)} KB package to /upload/v2/${client.itemName(itemId)}:upload (credentials: ${resolved.source})`,
              },
              {
                description:
                  "If the store answers IN_PROGRESS, poll fetchStatus until the upload succeeds or fails",
              },
            ],
            destructive: true,
            warnings,
            notes: [
              `Package SHA-256: ${digest}`,
              "This replaces the item's draft package. Nothing is submitted for review until chrome_web_store action=publish.",
            ],
          };
        },
        async () => {
          const job = await ctx.jobs.runWithDeadline(
            "chrome-web-store-upload",
            `Upload ${basename(file)} to the Chrome Web Store`,
            (args.max_wait_seconds ?? FOREGROUND_SECONDS) * 1000,
            async (j) => {
              j.setMeta("itemId", itemId);
              j.progress(`Uploading ${basename(file)}`);
              const res = await client.upload(itemId, bytes, ext === ".crx" ? basename(file) : undefined);
              let state = res.uploadState ?? "UPLOAD_STATE_UNSPECIFIED";
              const version = res.crxVersion ?? report.version;
              const deadline = Date.now() + UPLOAD_POLL_LIMIT_MS;
              while (state === "IN_PROGRESS" && Date.now() < deadline && !j.signal.aborted) {
                j.progress("The Chrome Web Store is processing the package");
                await sleep(UPLOAD_POLL_MS, j.signal);
                if (j.signal.aborted) break;
                const s = await client.fetchStatus(itemId);
                state = s.lastAsyncUploadState ?? state;
              }
              if (state !== "SUCCEEDED")
                return {
                  summary: `Upload of ${basename(file)} did not succeed: the Chrome Web Store reports ${state}.`,
                  data: { item_id: itemId, upload_state: state },
                  next_steps: [
                    "chrome_web_store action=status",
                    `chrome_extension_inspect action=inspect path=${JSON.stringify(args.path)} target=web-store`,
                  ],
                  isError: true,
                };
              return {
                summary: `Uploaded ${basename(file)} to item ${itemId}${version ? ` as version ${version}` : ""}. It is a draft: nothing is in review or published yet.`,
                data: { item_id: itemId, upload_state: state, version },
                next_steps: ["chrome_web_store action=publish (submits the draft for review)"],
              };
            },
          );
          if (!job.done)
            return detachedOutput(ctx, job.jobId, `Upload of ${basename(file)} to the Chrome Web Store`);
          return job.value;
        },
      );
    }

    // publish
    const body: CwsPublishRequest = {
      publishType: args.publish_type === "staged" ? "STAGED_PUBLISH" : "DEFAULT_PUBLISH",
      ...(args.skip_review !== undefined ? { skipReview: args.skip_review } : {}),
      ...(args.deploy_percentage !== undefined
        ? { deployInfos: [{ deployPercentage: args.deploy_percentage }] }
        : {}),
    };
    return withConfirmation(
      ctx,
      extra,
      destination,
      async () => {
        const warnings: string[] = [VISIBILITY_NOTE];
        let immediate = !!body.skipReview && body.publishType === "DEFAULT_PUBLISH";
        const notes: string[] = [];
        try {
          const current = await client.fetchStatus(itemId);
          notes.push(
            `Now — published: ${revision(current.publishedItemRevisionStatus)}; submitted: ${revision(current.submittedItemRevisionStatus)}.`,
          );
          if (current.submittedItemRevisionStatus?.state === "STAGED") immediate = true;
          if (current.submittedItemRevisionStatus?.state === "PENDING_REVIEW")
            warnings.unshift("A submission is already in review.");
        } catch (e) {
          notes.push(
            `Could not read the item's current status first: ${(e as Error).message.split("\n")[0]}`,
          );
        }
        return {
          title: immediate
            ? `Publish Chrome Web Store item ${itemId} (may go live immediately)`
            : `Submit Chrome Web Store item ${itemId} for review and publication`,
          steps: [
            {
              description: `POST /v2/${client.itemName(itemId)}:publish ${JSON.stringify(body)} (credentials: ${resolved.source})`,
            },
            {
              description: immediate
                ? "This can release the item immediately to its audience without another review."
                : body.publishType === "STAGED_PUBLISH"
                  ? "After approval the version is held as STAGED until it is published again"
                  : "After approval the version goes live to the item's audience without another step",
            },
          ],
          destructive: true,
          warnings: immediate
            ? ["A staged or review-exempt release can go live immediately.", ...warnings]
            : warnings,
          notes,
        };
      },
      async () => {
        const res = await client.publish(itemId, body);
        const state = res.state ?? "unknown";
        return {
          summary: `Submitted item ${itemId}: ${state}.${state === "PENDING_REVIEW" ? " Review usually takes a few days and can take weeks." : ""}${res.warningInfo ? "\nThe store returned warnings; see warning_info." : ""}`,
          data: { item_id: itemId, state, warning_info: res.warningInfo, publish_type: body.publishType },
          next_steps: ["chrome_web_store action=status to follow the review"],
        };
      },
    );
  },
});
