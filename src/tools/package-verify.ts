import { z } from "zod";
import { review } from "../distribution/artifacts";
import { authorize, profile, registryProfile } from "../distribution/profiles";
import { comparePrivate, session } from "../distribution/providers";
import { fail, guard } from "../distribution/registry";
import { background } from "../distribution/run";
import { release } from "../distribution/state";
import { dependencyIndex, install, reconcile, smoke } from "../distribution/verification";
import { defineTool, pathArg, withConfirmation } from "./types";
export const artifactArgs = z
  .array(z.string())
  .min(1)
  .max(16)
  .describe("Absolute paths of reviewed artifacts for one release");
export const packageVerifyTool = defineTool({
  name: "package_verify",
  title: "Verify a package installation",
  mutating: true,
  description:
    "Install each reviewed archive in a fresh environment, check imports and executables, optionally compare registry digests first. Public Python checks install dependencies from pypi.org, never TestPyPI. Executes untrusted code with host access.",
  input: {
    profile: registryProfile,
    path: pathArg("Source directory for routing checks"),
    artifacts: artifactArgs,
    destination: z
      .enum(["npm", "pypi", "testpypi"])
      .optional()
      .describe("Select a public destination or supply profile for offline dependency-free checks"),
    published: z.boolean().default(false).describe("Require matching registry SHA-256 digests"),
    imports: z
      .array(z.string().regex(/^[@a-zA-Z0-9_][\w@./-]*$/))
      .default([])
      .describe("Override default import names"),
  },
  async handler(args, ctx, extra) {
    if (!!args.destination === !!args.profile) fail("Select a destination or a registry profile.");
    const target = args.profile ? profile(ctx, args.profile) : undefined;
    const items = await review(args.artifacts, target),
      p = items[0].manifest,
      id = args.destination ?? target!.format;
    if (target) authorize(target, p.name, id === "npm");
    if ((id === "npm") !== (p.ecosystem === "npm")) fail("Wrong ecosystem.");
    for (const path of [args.path, ...args.artifacts]) guard(ctx, path, target ?? id, p.name);
    const hashes = items.map((i) => i.manifest.sha256);
    return withConfirmation(
      ctx,
      extra,
      { ...args, hashes, revision: target?.revision },
      () => ({
        title: "Install and execute " + p.name + " " + p.version,
        destructive: true,
        steps: hashes.map((description) => ({ description })),
        warnings: [
          "Only run trusted code. A disposable home is not an OS sandbox.",
          ...(id === "testpypi"
            ? [
                "Dependencies and build backends install from " +
                  dependencyIndex +
                  ", not TestPyPI, where anyone can register a name. A dependency that exists only on TestPyPI will not resolve.",
              ]
            : []),
        ],
      }),
      () =>
        background(ctx, extra.toolName, async (job) => {
          if (args.published) {
            const result = target
              ? await comparePrivate(await session(ctx, target, p.name), items)
              : await reconcile(ctx, id, items);
            if (result.status !== "published")
              return { summary: "Registry verification incomplete.", data: result, isError: true };
          }
          await smoke(ctx, items, args.imports, job.signal, !!target);
          job.setMeta("sha256", hashes);
          const state = release(ctx, id, p.name, p.version, target?.endpoint);
          if (!target && (args.published || !state.status))
            state.save(args.published ? "installation_verified" : "verified", hashes, state.stage);
          return {
            summary: "Clean installations and entry point checks passed.",
            data: {
              status: "installation_verified",
              hashes,
              install: target ? undefined : install(id, p),
              published: args.published,
            },
          };
        }),
    );
  },
});
