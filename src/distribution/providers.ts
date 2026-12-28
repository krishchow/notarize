import { writeFileSync } from "node:fs";
import { ok } from "../core/exec";
import type { ToolContext } from "../tools/types";
import type { Snapshot } from "./artifacts";
import { digest } from "./manifest";
import type { Profile } from "./profiles";
import { fail, normalize } from "./registry";
import { isolated, LONG_RUN, temporary } from "./run";
import { get } from "./verification";

type Assets = Map<string, string>;
/**
 * npm.pkg.github.com answers a tarball request with a redirect to a signed file-store URL. The first
 * was observed on 2026-12-28; the second is the npm store in GitHub's published package domains.
 */
const GITHUB_STORES = [
  "https://pkg-npm.githubusercontent.com",
  "https://npmregistryv2prod.blob.core.windows.net",
];
type Session = {
  account: string;
  token: () => Promise<string>;
  lookup: (version?: string) => Promise<Assets | null>;
};
function json(bytes: Buffer | string | null) {
  try {
    return JSON.parse(bytes?.toString() ?? "");
  } catch {
    fail("Invalid provider response. Check registry access.");
  }
}
export async function session(
  ctx: ToolContext,
  target: Profile,
  name: string,
  write = false,
): Promise<Session> {
  const { config: c, endpoint } = target;
  if (write && !c.publish) fail("Registry profile is read-only.");
  if (c.provider === "github") {
    const key = write ? c.write_token_env : c.token_env;
    const token = key && ctx.config.env[key];
    if (!token || !/^gh[ps]_[a-zA-Z0-9_]+$/.test(token))
      fail("Configure a GitHub classic PAT or Actions token for this operation in the profile.");
    let account: string;
    // GitHub owner and repository names keep their case but compare without it.
    const same = (a: unknown, b: string) => typeof a === "string" && a.toLowerCase() === b.toLowerCase();
    if (token.startsWith("ghs_")) {
      if (
        !c.repository ||
        ctx.config.env.GITHUB_ACTIONS !== "true" ||
        !same(ctx.config.env.GITHUB_REPOSITORY, c.repository)
      )
        fail("Actions token requires the profile's workflow repository.");
      const repo = json(await get(ctx, "https://api.github.com/repos/" + c.repository, 1024 * 1024, token));
      if (!same(repo.full_name, c.repository) || !Number.isSafeInteger(repo.id))
        fail("GitHub repository mismatch.");
      account = "Actions " + c.repository + " #" + repo.id;
    } else {
      const user = json(await get(ctx, "https://api.github.com/user", 1024 * 1024, token));
      if (!/^[a-z0-9-]+$/i.test(user?.login ?? "") || !Number.isSafeInteger(user?.id))
        fail("Cannot verify GitHub identity.");
      account = user.login + " #" + user.id;
    }
    return {
      account,
      token: async () => token,
      async lookup(version) {
        const raw = await get(ctx, endpoint + name.replace("/", "%2f"), 16 * 1024 * 1024, token);
        if (!raw) return null;
        const data = json(raw);
        if (data?.name !== name || !data.versions || typeof data.versions !== "object")
          fail("Unexpected GitHub package metadata.");
        if (!version) return new Map();
        if (!Object.hasOwn(data.versions, version)) return null;
        const pkg = data.versions[version];
        const url = pkg?.dist?.tarball;
        if (
          pkg?.name !== name ||
          pkg.version !== version ||
          typeof url !== "string" ||
          !url.startsWith(endpoint + "download/") ||
          /[?#\\]/.test(url) ||
          new URL(url).href !== url
        )
          fail("Unexpected GitHub download route.");
        const bytes = await get(ctx, url, 128 * 1024 * 1024, token, GITHUB_STORES);
        if (!bytes) fail("GitHub tarball unavailable. Retry verification.");
        return new Map([["package.tgz", digest(bytes)]]);
      },
    };
  }
  const awsProfile = write ? c.write_aws_profile : c.aws_profile;
  if (write && c.aws_profile && !awsProfile) fail("Configure write_aws_profile for publication.");
  const domain = ["--domain", c.domain, "--domain-owner", c.owner];
  const repo = [...domain, "--repository", c.repository, "--format", c.format];
  const aws = (args: string[], missing = false) =>
    temporary(async (dir) => {
      const opts = isolated(dir);
      const env: Record<string, string | undefined> = {
        ...opts.env,
        HOME: ctx.platform.homeDir,
        AWS_IGNORE_CONFIGURED_ENDPOINT_URLS: "true",
        AWS_PAGER: "",
      };
      if (!awsProfile)
        for (const k of [
          "AWS_ACCESS_KEY_ID",
          "AWS_SECRET_ACCESS_KEY",
          "AWS_SESSION_TOKEN",
          "AWS_WEB_IDENTITY_TOKEN_FILE",
          "AWS_ROLE_ARN",
          "AWS_ROLE_SESSION_NAME",
          "AWS_PROFILE",
        ])
          env[k] = ctx.config.env[k];
      const result = await ctx.runner.run(
        "aws",
        [...args, "--region", c.region, "--output", "json", ...(awsProfile ? ["--profile", awsProfile] : [])],
        { ...opts, env },
      );
      if (!ok(result)) {
        if (
          missing &&
          /^An error occurred \(ResourceNotFoundException\) when calling the ListPackageVersion(s|Assets) operation:/.test(
            result.stderr.trim(),
          )
        )
          return null;
        fail("AWS " + args[1] + " failed. Check AWS CLI authentication and repository permissions.");
      }
      const data = json(result.stdout);
      if (!data || typeof data !== "object") fail("Invalid AWS response.");
      return data;
    });
  const caller = await aws(["sts", "get-caller-identity"]);
  if (!/^arn:aws[^:]*:(iam|sts)::\d{12}:[\w+=,.@/-]+$/.test(caller.Arn ?? ""))
    fail("Cannot verify AWS identity.");
  const resolved = await aws(["codeartifact", "get-repository-endpoint", ...repo]);
  if (resolved.repositoryEndpoint !== endpoint) fail("CodeArtifact endpoint mismatch.");
  const scoped = name.startsWith("@");
  const packageName = scoped ? name.split("/")[1] : c.format === "pypi" ? normalize(name) : name;
  const namespace = scoped ? name.slice(1).split("/")[0] : undefined;
  const pkg = [...repo, "--package", packageName, ...(namespace ? ["--namespace", namespace] : [])];
  return {
    account: caller.Arn,
    async token() {
      const response = await aws([
        "codeartifact",
        "get-authorization-token",
        ...domain,
        "--duration-seconds",
        "900",
      ]);
      if (
        typeof response.authorizationToken !== "string" ||
        !/^[a-zA-Z0-9._+/=-]+$/.test(response.authorizationToken)
      )
        fail("Invalid AWS authorization token.");
      return response.authorizationToken;
    },
    async lookup(version) {
      if (!version) {
        const data = await aws(["codeartifact", "list-package-versions", ...pkg], true);
        if (data === null) return null;
        if (!Array.isArray(data.versions)) fail("Invalid CodeArtifact versions.");
        return data.versions.length ? new Map() : null;
      }
      const data = await aws(
        ["codeartifact", "list-package-version-assets", ...pkg, "--package-version", version],
        true,
      );
      if (data === null) return null;
      if (
        data.version !== version ||
        data.package !== packageName ||
        data.format !== c.format ||
        data.namespace !== namespace ||
        !Array.isArray(data.assets)
      )
        fail("Unexpected CodeArtifact identity.");
      const assets: Assets = new Map();
      for (const asset of data.assets) {
        const hash = asset?.hashes?.["SHA-256"];
        if (
          typeof asset?.name !== "string" ||
          !/^[-\w.!+]+$/.test(asset.name) ||
          !/^([a-f0-9]{64})$/.test(hash ?? "") ||
          assets.has(asset.name)
        )
          fail("Missing or invalid CodeArtifact checksum.");
        assets.set(asset.name, hash);
      }
      if (c.format === "npm" && (assets.size !== 1 || !assets.has("package.tgz")))
        fail("Unexpected npm asset.");
      return assets;
    },
  };
}

export async function comparePrivate(provider: Session, items: Snapshot[]) {
  const first = items[0].manifest;
  const remote = await provider.lookup(first.version);
  const missing: string[] = [],
    matched: string[] = [],
    mismatch: string[] = [];
  for (const { manifest: m } of items) {
    const hash = remote?.get(first.ecosystem === "npm" ? "package.tgz" : m.filename);
    (hash === undefined ? missing : hash === m.sha256 ? matched : mismatch).push(m.filename);
  }
  return {
    missing,
    matched,
    mismatch,
    status: mismatch.length ? "mismatch" : missing.length ? (remote ? "partial" : "not_found") : "published",
  };
}

export async function publishNpm(
  ctx: ToolContext,
  target: Profile,
  name: string,
  dir: string,
  path: string,
  tag: string | undefined,
  token: string,
  signal: AbortSignal,
) {
  const opts = isolated(dir, dir, signal, LONG_RUN);
  const endpoint = target.endpoint;
  const scope = name.startsWith("@") ? name.split("/")[0] + ":registry=" : "";
  writeFileSync(
    opts.env.NPM_CONFIG_USERCONFIG,
    [
      "registry=" + endpoint,
      scope ? scope + endpoint : "",
      endpoint.slice("https:".length) + ":_authToken=$" + "{REGISTRY_TOKEN}",
      "",
    ].join("\n"),
    { mode: 0o600 },
  );
  const result = await ctx.runner.run(
    "npm",
    [
      "publish",
      path,
      "--ignore-scripts",
      "--registry=" + endpoint,
      ...(scope ? ["--" + scope + endpoint] : []),
      // No --tag unless one was chosen: npm's own default keeps its prerelease and downgrade guards.
      ...(tag ? ["--tag=" + tag] : []),
    ],
    { ...opts, env: { ...opts.env, REGISTRY_TOKEN: token }, secrets: [token] },
  );
  return ok(result);
}
