import { z } from "zod";
import { review } from "../distribution/artifacts";
import { fail, guard } from "../distribution/registry";
import { background } from "../distribution/run";
import { release } from "../distribution/state";
import { install, reconcile, smoke } from "../distribution/verification";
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
    "Install each reviewed archive in a fresh environment, check imports and executables, optionally compare registry downloads first. Executes untrusted code with host access.",
  input: {
    path: pathArg("Source directory for routing checks"),
    artifacts: artifactArgs,
    destination: z.enum(["npm", "pypi", "testpypi"]).describe("Dependency and verification destination"),
    published: z.boolean().default(false).describe("Require byte-identical registry downloads"),
    imports: z
      .array(z.string().regex(/^[@a-zA-Z0-9_][\w@./-]*$/))
      .default([])
      .describe("Override default import names"),
  },
  async handler(args, ctx, extra) {
    const items = await review(args.artifacts),
      p = items[0].manifest,
      id = args.destination;
    if ((id === "npm") !== (p.ecosystem === "npm")) fail("Wrong ecosystem.");
    for (const path of [args.path, ...args.artifacts]) guard(ctx, path, id, p.name);
    const hashes = items.map((i) => i.manifest.sha256);
    return withConfirmation(
      ctx,
      extra,
      { ...args, hashes },
      () => ({
        title: "Install and execute " + p.name + " " + p.version,
        destructive: true,
        steps: hashes.map((description) => ({ description })),
        warnings: ["Only run trusted code. A disposable home is not an OS sandbox."],
      }),
      () =>
        background(ctx, extra.toolName, async (job) => {
          if (args.published) {
            const result = await reconcile(ctx, id, items);
            if (result.status !== "published")
              return { summary: "Registry verification incomplete.", data: result, isError: true };
          }
          await smoke(ctx, items, args.imports, job.signal, id);
          job.setMeta("sha256", hashes);
          const state = release(ctx, id, p.name, p.version);
          if (args.published || !state.status)
            state.save(args.published ? "installation_verified" : "verified", hashes, state.stage);
          return {
            summary: "Clean installations and entry point checks passed.",
            data: {
              status: "installation_verified",
              hashes,
              install: install(id, p),
              published: args.published,
            },
          };
        }),
    );
  },
});
