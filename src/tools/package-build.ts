import { mkdirSync, readdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { expandHome } from "../core/config";
import { ToolError } from "../core/result";
import { type Artifact, review } from "../distribution/artifacts";
import { discover, MALFORMED } from "../distribution/manifest";
import { authorize, profile, registryProfile } from "../distribution/profiles";
import { fail, guard, normalize } from "../distribution/registry";
import { background, command, isolated, LONG_RUN, temporary } from "../distribution/run";
import { release } from "../distribution/state";
import { defineTool, pathArg, withConfirmation } from "./types";

export const packageBuildTool = defineTool({
  name: "package_build",
  title: "Build package artifacts",
  mutating: true,
  description:
    "Run the selected package manager and inspect a fresh output directory. Python builds require twine check --strict. May execute project code.",
  input: {
    profile: registryProfile,
    path: pathArg("Single package directory"),
    manager: z
      .enum(["npm", "pnpm", "yarn", "yarn-classic", "uv", "python"])
      .describe("Pack tool or Python build frontend"),
    build_script: z.boolean().default(false).describe("Run the npm-family build script before packing"),
  },
  async handler(args, ctx, extra) {
    const path = realpathSync(expandHome(args.path, ctx.platform.homeDir)),
      manager = args.manager;
    const python = ["python", "uv"].includes(manager);
    const target = args.profile ? profile(ctx, args.profile) : undefined;
    const project = discover(ctx, path, target).find(
      (p) => p.path === path && p.ecosystem === (python ? "python" : "npm"),
    );
    if (!project) fail("No matching project in that directory.");
    if (project.issues.some((i) => i.startsWith(MALFORMED)))
      fail("Malformed package metadata. Review package.json or pyproject.toml.");
    // A build has no destination yet, so either public Python index is acceptable routing.
    if (target) authorize(target, project.name, !python);
    guard(ctx, path, target ?? (python ? "python" : "npm"), project.name);
    return withConfirmation(
      ctx,
      extra,
      { ...args, revision: target?.revision },
      () => ({
        title: "Build with " + manager,
        destructive: true,
        steps: [
          {
            description:
              "Run project code in " +
              path +
              " with a temporary home. Keep artifacts in a new temporary directory.",
          },
        ],
      }),
      () =>
        background(ctx, extra.toolName, (job) =>
          temporary(async (dir) => {
            const out = join(dir, "out");
            mkdirSync(out);
            await temporary(async (home) => {
              const options = isolated(home, path, job.signal, LONG_RUN);
              if (target)
                Object.assign(options.env, {
                  UV_OFFLINE: "1",
                  PIP_NO_INDEX: "1",
                  NPM_CONFIG_OFFLINE: "true",
                  YARN_ENABLE_NETWORK: "0",
                });
              const cmd = manager === "yarn-classic" ? "yarn" : manager === "python" ? "python3" : manager;
              if (!python && args.build_script) await command(ctx, cmd, ["run", "build"], options);
              const argv = python
                ? manager === "uv"
                  ? ["build", ...(target ? ["--no-build-isolation"] : []), "--out-dir", out]
                  : ["-m", "build", ...(target ? ["--no-isolation"] : []), "--outdir", out]
                : [
                    "pack",
                    ...(cmd === "yarn"
                      ? [manager === "yarn" ? "--out" : "--filename", join(out, "package.tgz")]
                      : ["--pack-destination", out]),
                  ];
              await command(ctx, cmd, argv, options);
            });
            const paths = readdirSync(out)
              .filter((f) => /\.(tgz|whl|tar\.gz)$/.test(f))
              .map((f) => join(out, f));
            let manifests: Artifact[];
            try {
              manifests = (await review(paths, target)).map((i) => i.manifest);
            } catch (e) {
              // Returning keeps the output directory, so the blocked archive can still be inspected.
              if (!(e instanceof ToolError) || !e.message.includes("Resolve artifact blockers")) throw e;
              return {
                summary: e.message + " The archives were kept and nothing was recorded.",
                data: { artifacts: paths },
                isError: true,
                next_steps: ["Fix the named issue and rebuild, or read an archive with package_inspect."],
              };
            }
            if (
              manifests.some(
                (m) =>
                  m.ecosystem !== project.ecosystem ||
                  (project.name &&
                    (python ? normalize(project.name) !== normalize(m.name) : project.name !== m.name)) ||
                  (project.version && m.version !== project.version),
              )
            )
              fail("Build identity disagrees with source.");
            if (python)
              await temporary((home) =>
                command(ctx, "twine", ["check", "--strict", ...paths], isolated(home, home, job.signal)),
              );
            const hashes = manifests.map((m) => m.sha256);
            job.setMeta("sha256", hashes);
            const first = manifests[0];
            if (!target)
              for (const id of python ? (["pypi", "testpypi"] as const) : (["npm"] as const)) {
                const state = release(ctx, id, first.name, first.version);
                if (!state.status) state.save("built", hashes);
              }
            return {
              summary: "Built and checked " + paths.length + " artifacts.",
              data: { manifests },
              next_steps: ["Review files and digests, then call package_verify with artifacts."],
            };
          }, true),
        ),
    );
  },
});
