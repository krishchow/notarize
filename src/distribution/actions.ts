import { z } from "zod";
import type { ToolOutput } from "../core/result";
import { artifactArgs } from "../tools/package-verify";
import { pathArg, type ToolContext, type ToolExtra, withConfirmation } from "../tools/types";
import { materialize, review } from "./artifacts";
import { digest } from "./manifest";
import { credential, npm, stages, verifyStage, who } from "./npm";
import { publisher, upload } from "./python";
import { fail, guard, normalize, type RegistryId } from "./registry";
import { background, command, isolated, temporary } from "./run";
import { release, stageId } from "./state";
import { lookup, reconcile } from "./verification";
export const common = {
  path: pathArg("Package source directory to check before any public query"),
  name: z
    .string()
    .regex(/^(?:@[a-z0-9_.-]+\/)?[a-zA-Z0-9_][\w.-]*$/)
    .describe("Public package name"),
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
  const { name, action, tag = "latest" } = args,
    isNpm = id === "npm";
  if (!isNpm && name.includes("/")) fail("Use a Python project name.");
  guard(ctx, args.path, id, name);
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
  const items = await review(args.artifacts ?? []);
  const p = items[0].manifest;
  if (
    (isNpm ? p.name !== name : normalize(p.name) !== normalize(name)) ||
    isNpm !== (p.ecosystem === "npm") ||
    (args.version && args.version !== p.version)
  )
    fail("Requested identity differs from reviewed files.");
  for (const item of items) guard(ctx, item.manifest.path, id, name);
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
  const state = release(ctx, id, name, p.version);
  const differs =
    action !== "verify" &&
    ["staged", "publishing", "partial"].includes(state.status ?? "") &&
    !!state.hashes?.length &&
    JSON.stringify([...state.hashes].sort()) !== JSON.stringify([...hashes].sort());
  const locked = () =>
    fail(
      "Interrupted release has different digests. Restore the complete original artifact set and verify first.",
    );
  // npm holds one immutable tarball per version, so a record of other bytes is stale once neither the
  // registry nor the stage list has that version (checked below). Python releases stay locked.
  if (differs && (!isNpm || action === "approve")) locked();
  const compare = async () => {
    const before = await reconcile(ctx, id, items);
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
  const before = await reconcile(ctx, id, items);
  if (differs && before.status !== "not_found") locked();
  if (before.status === "published" || before.status === "mismatch")
    return {
      summary: "Registry comparison " + before.status,
      data: before,
      isError: before.status === "mismatch",
    };
  const token = await credential(ctx, id, args);
  if (!token) fail("Authentication required. Run auth_status for setup.");
  const account = isNpm ? await who(ctx, token) : args.account;
  if (!account) fail("Supply the PyPI account label that owns this token. Confirm ownership locally.");
  const sid = action === "approve" ? stageId(args.stage_id ?? state.stage) : undefined;
  if (sid) await verifyStage(ctx, token, sid, name, p.version, tag, p.sha256);
  if (isNpm && !sid) {
    const list = await temporary(async (dir) => stages(await npm(ctx, dir, token, ["stage", "list", name])));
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
    access: "public",
    tag,
    hashes,
    sid,
    missing: before.missing,
    prior: state.status,
    credentialHash: digest(token),
  };
  const title = [action, id, name, p.version, "public", isNpm ? tag : "", sid ?? "", "as", account]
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
        ...(action === "publish" && isNpm
          ? ["Prefer stage for interactive first releases. Direct publishing is irreversible."]
          : []),
        ...(!isNpm ? ["Account label is user supplied. Verify the token owner locally."] : []),
        ...(before.status === "partial" ? ["Partial release. Only missing artifacts will upload."] : []),
        ...(state.status === "publishing"
          ? ["An earlier attempt may still be propagating. Check status before retrying."]
          : []),
        ...(differs
          ? [
              "An earlier attempt recorded different digests. The registry and the stage list no longer have this version, so this release replaces that record.",
            ]
          : []),
      ],
    }),
    () =>
      background(ctx, extra.toolName, (job) =>
        temporary(async (dir) => {
          job.setMeta("destination", id);
          job.setMeta("sha256", hashes);
          const latest = release(ctx, id, name, p.version);
          if (latest.status !== state.status || latest.stage !== state.stage)
            fail("Release state changed. Verify again before publishing.");
          const paths = materialize(dir, pending);
          if (!isNpm)
            await command(ctx, "twine", ["check", "--strict", ...paths], isolated(dir, dir, job.signal));
          if (job.signal.aborted) fail("Publication cancelled.");
          state.save("publishing", hashes, sid);
          let success = true;
          if (isNpm) {
            const argv = sid
              ? ["stage", "approve", sid]
              : [
                  ...(action === "stage" ? ["stage"] : []),
                  "publish",
                  paths[0],
                  "--access=public",
                  "--tag=" + tag,
                ];
            let result: any;
            try {
              result = await npm(ctx, dir, token, argv, job.signal);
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
          } else success = await upload(ctx, id, args.uploader ?? "uv", dir, paths, token, job.signal);
          const after = await reconcile(ctx, id, items);
          const status = after.status === "not_found" && success ? "propagating" : after.status;
          state.save(status === "propagating" ? "publishing" : status, hashes, sid);
          return {
            summary: "Registry comparison " + status,
            data: { ...after, status },
            isError: status !== "published" && status !== "propagating",
            next_steps: [
              status === "published"
                ? "Run package_verify with published=true."
                : "Retry verify before resubmitting. Check credentials and approve only missing artifacts.",
            ],
          };
        }),
      ),
  );
}
