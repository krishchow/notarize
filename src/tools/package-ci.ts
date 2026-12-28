import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { z } from "zod";
import { expandHome } from "../core/config";
import { ok } from "../core/exec";
import { digest, discover, MALFORMED } from "../distribution/manifest";
import { fail, guard } from "../distribution/registry";
import { isolated, temporary } from "../distribution/run";
import { generate, validate } from "../distribution/workflows";
import { defineTool, pathArg, withConfirmation } from "./types";

const target = z.strictObject({
  directory: z
    .string()
    .regex(/^(?:\.|[\w-]+(?:\/[\w.-]+)*)$/)
    .refine((s) => !s.split("/").includes(".."))
    .describe("Relative package directory"),
  destination: z.enum(["npm", "pypi", "testpypi"]).describe("OIDC provider"),
  environment: z
    .string()
    .regex(/^[\w.-]+$/)
    .describe("Protected environment name"),
  manager: z.enum(["npm", "pnpm", "yarn"]).default("npm").describe("Node package manager"),
  stage: z.boolean().default(false).describe("Use npm stage publish"),
  build: z.boolean().default(false).describe("Run the Node build script"),
});
export const packageCiTool = defineTool({
  name: "package_ci",
  title: "Trusted publishing workflows",
  mutating: true,
  description:
    "For public registries only. Inspect or validate a GitHub workflow, generate a preview, write a new file without replacing existing conventions, or separately dispatch a matching remote workflow on a tag. Configure protected environment reviewers on GitHub.",
  input: {
    action: z.enum(["inspect", "validate", "generate", "write", "dispatch"]).describe("Workflow operation"),
    path: pathArg("Repository directory"),
    workflow: z
      .string()
      .regex(/^[\w.-]+\.ya?ml$/)
      .default("publish.yml")
      .describe("Workflow filename"),
    targets: z.array(target).default([]).describe("One target per package and destination"),
    repository: z
      .string()
      .regex(/^[\w-]+\/[\w-][\w.-]*$/)
      .optional()
      .describe("Explicit GitHub owner/repo for dispatch"),
    tag: z
      .string()
      .regex(/^v\d[\w.+-]*$/)
      .optional()
      .describe("Existing release tag for dispatch"),
  },
  async handler(args, ctx, extra) {
    const root = realpathSync(expandHome(args.path, ctx.platform.homeDir)),
      folder = join(root, ".github/workflows"),
      file = join(folder, args.workflow);
    for (const p of [dirname(folder), folder, file])
      if (existsSync(p) && lstatSync(p).isSymbolicLink()) fail("Refusing workflow symlink.");
    const current = existsSync(file) ? readFileSync(file, "utf8") : undefined;
    if (["inspect", "validate"].includes(args.action)) {
      if (!current) fail("Workflow missing. Choose a filename or generate a preview.");
      const report = validate(current, args.targets);
      return {
        summary: "Reviewed " + file,
        data: { ...report, sha256: digest(current) },
        isError: args.action === "validate" && !!report.issues.length,
      };
    }
    if (!args.targets.length) fail("Select at least one target.");
    for (const t of args.targets) {
      if (t.stage && t.destination !== "npm") fail("Only npm supports staging.");
      const dir = resolve(root, t.directory);
      if (realpathSync(dir) !== dir) fail("Select a repository directory without symlinks.");
      const p = discover(ctx, dir).find(
        (p) => p.path === dir && p.ecosystem === (t.destination === "npm" ? "npm" : "python"),
      );
      if (!p || p.issues.some((i) => i === "Private package" || i.startsWith(MALFORMED)))
        fail("Select a public package directory with readable metadata.");
      guard(ctx, dir, t.destination, p.name);
    }
    const yaml = generate(args.targets);
    if (args.action === "generate")
      return {
        summary: "Preview only. Choose a new filename to preserve existing workflows.",
        data: { yaml, exists: !!current },
      };
    if (args.action === "write") {
      if (current !== undefined) fail("Workflow exists. Preserve it and choose a separate filename.");
      return withConfirmation(
        ctx,
        extra,
        { ...args, yaml },
        () => ({ title: "Create " + file, destructive: true, steps: [{ description: yaml }] }),
        async () => {
          mkdirSync(folder, { recursive: true });
          writeFileSync(file, yaml, { flag: "wx" });
          return {
            summary: "Created " + file,
            next_steps: [
              "Protect each environment and configure trusted publishers before pushing a version tag.",
            ],
          };
        },
      );
    }
    const repo = args.repository,
      tag = args.tag;
    if (!repo || !tag || !current || validate(current, args.targets).issues.length)
      fail("Dispatch requires repository, tag and a validated workflow.");
    return temporary(async (dir) => {
      const opts = isolated(dir);
      // gh keeps its token in the login keychain by default, which macOS finds through HOME. Only gh
      // gets the real home and its own token; the rest of the environment stays replaced.
      const ghToken = ctx.config.env.GH_TOKEN || ctx.config.env.GITHUB_TOKEN;
      async function gh(argv: string[]) {
        const result = await ctx.runner.run("gh", argv, {
          ...opts,
          timeoutMs: 20000,
          env: {
            ...opts.env,
            HOME: ctx.platform.homeDir,
            GH_CONFIG_DIR: join(ctx.platform.homeDir, ".config/gh"),
            GH_HOST: "github.com",
            ...(ghToken ? { GH_TOKEN: ghToken } : {}),
          },
          secrets: ghToken ? [ghToken] : [],
        });
        if (!ok(result)) fail("Check gh authentication, repository, workflow and tag.");
        return result.stdout.trim();
      }
      const account = await gh(["api", "user", "--jq", ".login"]);
      if (!/^[\w-]+$/.test(account)) fail("Cannot resolve GitHub account.");
      const sha = await gh(["api", "repos/" + repo + "/commits/" + tag, "--jq", ".sha"]);
      if (!/^[a-f0-9]{40}$/.test(sha)) fail("Invalid remote tag.");
      const remote = await gh([
        "api",
        "repos/" + repo + "/contents/.github/workflows/" + args.workflow + "?ref=" + sha,
        "--jq",
        ".content",
      ]);
      if (Buffer.from(remote, "base64").toString() !== current)
        fail("Tagged workflow differs from local review.");
      return withConfirmation(
        ctx,
        extra,
        { ...args, sha, account, workflowHash: digest(current) },
        () => ({
          title: "Dispatch publishing as " + account,
          destructive: true,
          steps: [{ description: [repo, args.workflow, tag, sha, JSON.stringify(args.targets)].join(" ") }],
        }),
        async () => {
          await gh(["workflow", "run", args.workflow, "--repo", repo, "--ref", tag]);
          return { summary: "Requested publishing workflow for " + tag };
        },
      );
    });
  },
});
