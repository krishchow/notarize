import { prerelease } from "semver";
import { z } from "zod";
import type { ToolOutput } from "../core/result";
import { artifactArgs } from "../tools/package-verify";
import { pathArg, type ToolContext, type ToolExtra, withConfirmation } from "../tools/types";
import { materialize, review } from "./artifacts";
import { digest } from "./manifest";
import { credential, npm, stages, verifyStage, who } from "./npm";
import { authorize, profile, registryProfile } from "./profiles";
import { comparePrivate, publishNpm, session } from "./providers";
import { publisher, upload } from "./python";
import { fail, guard, normalize, type RegistryId } from "./registry";
import { background, command, isolated, temporary } from "./run";
import { release, stageId } from "./state";
import { lookup, reconcile } from "./verification";
export const common = {
  profile: registryProfile,
  path: pathArg("Package source directory to check before any registry query"),
  name: z
    .string()
    .regex(/^(?:@[a-z0-9_.-]+\/)?[a-zA-Z0-9_][\w.-]*$/)
    .describe("Package name"),
  version: z
    .string()
    .regex(/^\d[\w.!+-]*$/)
    .optional()
    .describe("Exact version for status or stage recovery"),
  artifacts: artifactArgs.optional(),
  sha256: z
    .array(z.string().regex(/^[a-f0-9]{64}$/))
    .optional()
    .describe("Expected reviewed digests in artifact order. Pass these when resuming or auto-confirming."),
  token_env: z
    .string()
    .regex(/^[A-Za-z_]\w*$/)
    .optional()
    .describe("Token environment variable name only. Defaults to NPM_TOKEN, PYPI_TOKEN or TESTPYPI_TOKEN"),
  demurely_ref: z
    .string()
    .regex(/^keyring:\/\/[\w.-]+\/[\w.-]+$/)
    .optional()
    .describe("Optional Demurely keyring://service/account reference"),
};
type Args = z.infer<z.ZodObject<typeof common>> & {
  action: string;
  tag?: string;
  stage_id?: string;
  account?: string;
  uploader?: "uv" | "twine";
  repository?: string;
  workflow?: string;
  environment?: string;
};
export async function registryAction(
  args: Args,
  ctx: ToolContext,
  extra: ToolExtra,
  id: RegistryId,
): Promise<ToolOutput> {
  const { name, action } = args,
    isNpm = id === "npm";
  // Without an explicit tag npm applies "latest" itself, and refuses to for a prerelease or for a
  // version below the current latest. Passing --tag=latest would switch both guards off.
  const tag = args.tag ?? "latest",
    tagArgs = args.tag ? ["--tag=" + args.tag] : [];
  if (!isNpm && name.includes("/")) fail("Use a Python project name.");
  const target = args.profile ? profile(ctx, args.profile) : undefined;
  if (target) {
    authorize(target, name, isNpm);
    if (
      !["auth_status", "availability", "status", "publish", "verify", "validate"].includes(action) ||
      args.stage_id
    )
      fail("This profile does not support staging or trusted publisher setup.");
    if (
      args.account ||
      args.token_env ||
      args.demurely_ref ||
      args.repository ||
      args.environment ||
      args.workflow
    )
      fail("Configure private credentials and repository only in the profile.");
    if (action === "publish" && !target.config.publish) fail("Registry profile is read-only.");
  }
  const destination = target ? target.config.provider + " " + target.key + " " + target.endpoint : id;
  guard(ctx, args.path, target ?? id, name);
  if (target && ["auth_status", "availability", "status"].includes(action)) {
    const provider = await session(ctx, target, name);
    const auth = { account: provider.account, destination, publish_enabled: target.config.publish };
    if (action === "auth_status")
      return { summary: "Verified provider identity. Write grants have not been tested.", data: auth };
    const version = action === "status" ? args.version : undefined;
    const assets = await provider.lookup(version);
    return {
      summary: assets ? "Registry record found." : "No visible record. Check permissions before publishing.",
      data: {
        ...auth,
        found: !!assets,
        version,
        files: assets ? [...assets.keys()] : [],
        last_attempt: version ? release(ctx, id, name, version, target.endpoint).status : undefined,
      },
    };
  }
  if (action === "trusted_publisher") {
    return {
      summary:
        "Register and verify your email on the selected site, enable 2FA, then add a pending GitHub publisher for a new project. For existing packages use project Publishing settings.",
      data: publisher(id, name, args.repository, args.workflow, args.environment),
      next_steps: [
        "On invalid-publisher compare owner, repo, workflow filename and environment exactly. Check job id-token: write, runner and selected index with package_ci validate.",
      ],
    };
  }
  if (action === "availability" || action === "status") {
    const version = action === "status" ? args.version : undefined;
    const found = await lookup(ctx, id, name, version);
    const state = version ? release(ctx, id, name, version) : undefined;
    return {
      summary: found
        ? "Registry record found."
        : "No public record found. This does not guarantee availability.",
      data: {
        found: !!found,
        version: found?.version,
        files: found?.files.map((f) => f.filename).filter(Boolean),
        stage_id: state?.stage,
        last_attempt: state?.status,
      },
    };
  }
  if (action === "auth_status" || action === "stages" || action === "stage_status") {
    const token = await credential(ctx, id, args);
    if (!token)
      return {
        summary: isNpm
          ? "Run npm login locally and complete browser authentication and 2FA."
          : "Configure a destination-specific API token locally or use trusted_publisher. Account registration and 2FA are separate for TestPyPI.",
        data: { status: "awaiting_auth" },
      };
    if (!isNpm)
      return {
        summary: "Token configured. PyPI does not verify token ownership through a whoami endpoint.",
        data: { status: "configured", destination: id },
      };
    const account = await who(ctx, token);
    if (action === "auth_status") return { summary: "Authenticated with npm.", data: { account } };
    const sid = args.stage_id ?? (args.version ? release(ctx, id, name, args.version).stage : undefined);
    const argv = action === "stages" ? ["stage", "list", name] : ["stage", "view", stageId(sid)];
    const list = await temporary(async (dir) => stages(await npm(ctx, dir, token, argv)));
    return {
      summary: "Checked npm staging records.",
      data: { account, stages: list.filter((s) => s.name === name) },
    };
  }
  const items = await review(args.artifacts ?? [], target);
  const p = items[0].manifest;
  if (
    (isNpm ? p.name !== name : normalize(p.name) !== normalize(name)) ||
    isNpm !== (p.ecosystem === "npm") ||
    (args.version && args.version !== p.version)
  )
    fail("Requested identity differs from reviewed files.");
  for (const item of items) guard(ctx, item.manifest.path, target ?? id, name);
  const hashes = items.map((i) => i.manifest.sha256);
  if (args.sha256 && JSON.stringify(args.sha256) !== JSON.stringify(hashes))
    fail("Artifact digests differ from review.");
  if (action === "validate")
    return withConfirmation(
      ctx,
      extra,
      { ...args, hashes },
      () => ({ title: "Run strict Twine checks", steps: hashes.map((description) => ({ description })) }),
      () =>
        background(ctx, extra.toolName, (job) =>
          temporary(async (dir) => {
            await command(
              ctx,
              "twine",
              ["check", "--strict", ...materialize(dir, items)],
              isolated(dir, dir, job.signal),
            );
            return { summary: "Twine validation passed.", data: { hashes } };
          }),
        ),
    );
  const state = release(ctx, id, name, p.version, target?.endpoint);
  if (isNpm && !args.tag && ["stage", "publish"].includes(action) && prerelease(p.version))
    fail("A prerelease needs an explicit tag such as next. tag=latest would make it the default install.");
  const differs =
    action !== "verify" &&
    ["staged", "publishing", "partial"].includes(state.status ?? "") &&
    !!state.hashes?.length &&
    JSON.stringify([...state.hashes].sort()) !== JSON.stringify([...hashes].sort());
  // An upload recorded as starting long ago that the registry still does not show did not land.
  const abandoned =
    state.status === "publishing" && !!state.at && ctx.now().getTime() - Date.parse(state.at) > 15 * 60000;
  // A comparison that finds every file settles the record, so later additions are not locked out.
  const settle = (status: string) => {
    if (status === "published" && !["published", "installation_verified"].includes(state.status ?? ""))
      state.save("published", hashes, state.stage);
  };
  const locked = () =>
    fail(
      "Interrupted release has different digests. Restore the complete original artifact set and verify first.",
    );
  // A record of other bytes is stale once the registry does not have that version (checked below).
  // Public npm also checks the stage list. Python and profile releases, where several files upload
  // one by one, unlock only after the earlier attempt is clearly abandoned.
  if (differs && (action === "approve" || ((target || !isNpm) && !abandoned))) locked();
  const reader = target ? await session(ctx, target, name) : undefined;
  const check = () => (reader ? comparePrivate(reader, items) : reconcile(ctx, id, items));
  const compare = async () => {
    const before = await check();
    settle(before.status);
    const pending = before.status === "not_found" && state.status === "publishing";
    return {
      summary: pending
        ? "Publication may still be propagating. Retry verify."
        : "Registry comparison " + before.status,
      data: { ...before, stage_id: state.stage, propagation_pending: pending },
      isError: before.status !== "published",
    };
  };
  if (action === "verify") return background(ctx, extra.toolName, compare);
  const before = await check();
  if (differs && before.status !== "not_found") locked();
  settle(before.status);
  if (before.status === "published" || before.status === "mismatch")
    return {
      summary: "Registry comparison " + before.status,
      data: before,
      isError: before.status === "mismatch",
    };
  // A scoped override may replace a GitHub publishConfig only for an explicitly
  // configured mirror, after checking the exact released tarball.
  let source: { key: string; revision: string; account: string } | undefined;
  if (target?.mirror) {
    const origin = profile(ctx, target.mirror);
    if (origin.config.provider !== "github") fail("Mirror source must be GitHub Packages.");
    authorize(origin, name, true);
    const upstream = await session(ctx, origin, name);
    if ((await comparePrivate(upstream, items)).status !== "published")
      fail("GitHub source bytes are missing or differ. Verify the original release before mirroring.");
    source = { key: origin.key, revision: origin.revision, account: upstream.account };
  }
  const writer = target ? await session(ctx, target, name, true) : undefined;
  const token = writer ? undefined : await credential(ctx, id, args);
  if (!writer && !token) fail("Authentication required. Run auth_status for setup.");
  const account = writer?.account ?? (isNpm ? await who(ctx, token!) : args.account);
  if (!account) fail("Supply the PyPI account label that owns this token. Confirm ownership locally.");
  const sid = action === "approve" ? stageId(args.stage_id ?? state.stage) : undefined;
  if (sid) await verifyStage(ctx, token!, sid, name, p.version, tag, p.sha256);
  if (!target && isNpm && !sid) {
    const list = await temporary(async (dir) => stages(await npm(ctx, dir, token!, ["stage", "list", name])));
    if (list.some((s) => s.name === name && s.version === p.version)) {
      if (differs) locked();
      fail("A stage exists for this version. Check stages and approve the matching ID instead.");
    }
  }
  const pending = items.filter((i) => before.missing.includes(i.manifest.filename));
  const binding = {
    ...args,
    id,
    account,
    access: target ? "provider policy" : "public",
    destination,
    revision: target?.revision,
    reader: reader?.account,
    source,
    tag,
    hashes,
    sid,
    missing: before.missing,
    prior: state.status,
    credentialHash: token ? digest(token) : undefined,
  };
  const title = [
    action,
    destination,
    source ? "from GitHub Packages " + source.key : "",
    name,
    p.version,
    target ? "provider-managed visibility" : "public",
    isNpm ? (args.tag ?? "default dist-tag") : "",
    sid ?? "",
    "as",
    account,
  ]
    .filter(Boolean)
    .join(" ");
  return withConfirmation(
    ctx,
    extra,
    binding,
    () => ({
      title,
      destructive: true,
      steps: pending.map((i) => ({ description: i.manifest.filename + " SHA-256 " + i.manifest.sha256 })),
      warnings: [
        ...(action === "stage" ? ["For a new name npm creates a public placeholder before approval."] : []),
        ...(target
          ? ["Direct upload. Verify repository access and package visibility before approving."]
          : []),
        ...(!target && action === "publish" && isNpm
          ? ["Prefer stage for interactive first releases. Direct publishing is irreversible."]
          : []),
        ...(!target && !isNpm ? ["Account label is user supplied. Verify the token owner locally."] : []),
        ...(before.status === "partial" ? ["Partial release. Only missing artifacts will upload."] : []),
        ...(state.status === "publishing"
          ? ["An earlier attempt may still be propagating. Check status before retrying."]
          : []),
        ...(differs
          ? [
              "An earlier attempt recorded different digests. The registry no longer has this version, so this release replaces that record.",
            ]
          : []),
      ],
    }),
    () =>
      background(ctx, extra.toolName, (job) =>
        temporary(async (dir) => {
          job.setMeta("destination", destination);
          job.setMeta("sha256", hashes);
          const latest = release(ctx, id, name, p.version, target?.endpoint);
          if (latest.status !== state.status || latest.stage !== state.stage)
            fail("Release state changed. Verify again before publishing.");
          const paths = materialize(dir, pending);
          if (!isNpm)
            await command(ctx, "twine", ["check", "--strict", ...paths], isolated(dir, dir, job.signal));
          if (job.signal.aborted) fail("Publication cancelled.");
          if (
            (target && profile(ctx, target.key).revision !== target.revision) ||
            (source && profile(ctx, source.key).revision !== source.revision)
          )
            fail("Registry profile changed. Preview again.");
          const secret = writer ? await writer.token() : token!;
          state.save("publishing", hashes, sid);
          let success = true;
          if (isNpm && target)
            success = await publishNpm(ctx, target, name, dir, paths[0], args.tag, secret, job.signal);
          else if (isNpm) {
            const argv = sid
              ? ["stage", "approve", sid]
              : [
                  ...(action === "stage" ? ["stage"] : []),
                  "publish",
                  paths[0],
                  "--access=public",
                  ...tagArgs,
                ];
            let result: any;
            try {
              result = await npm(ctx, dir, secret, argv, job.signal);
            } catch (e) {
              // npm refused or was interrupted (EOTP without a TTY is routine). A failed approval leaves
              // the stage as it was; anything else is recorded as failed so that a rebuilt tarball is
              // not locked out. The registry itself refuses a second upload of a version.
              state.save(sid ? "staged" : "failed", hashes, sid);
              throw e;
            }
            if (action === "stage") {
              const stage = stageId(result?.stageId ?? result?.[name]?.stageId);
              state.save("staged", hashes, stage);
              job.setMeta("stage_id", stage);
              return {
                summary: "Staged. Review and complete npm approval with 2FA locally.",
                data: { stage_id: stage, status: "staged" },
                next_steps: [
                  "npm_registry action=approve or approve on npmjs.com and run npm_registry action=verify.",
                ],
              };
            }
          } else
            success = await upload(
              ctx,
              id,
              args.uploader ?? "uv",
              dir,
              paths,
              secret,
              job.signal,
              target?.endpoint,
            );
          const after = await check();
          const status = after.status === "not_found" ? (success ? "propagating" : "failed") : after.status;
          state.save(status === "propagating" ? "publishing" : status, hashes, sid);
          return {
            summary: "Registry comparison " + status,
            data: { ...after, status, destination },
            isError: status !== "published" && status !== "propagating",
            next_steps: [
              status === "published"
                ? target
                  ? "Run package_verify with this profile and published=true."
                  : "Run package_verify with published=true."
                : "Retry verify before resubmitting. Check credentials and approve only missing artifacts.",
            ],
          };
        }),
      ),
  );
}
