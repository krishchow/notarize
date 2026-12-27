import { cpSync, readdirSync, readFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createContext } from "../../src/context";
import { ConfirmManager } from "../../src/core/confirm";
import { JobManager } from "../../src/core/jobs";
import { review } from "../../src/distribution/artifacts";
import { discover } from "../../src/distribution/manifest";
import { guard } from "../../src/distribution/registry";
import { temporary } from "../../src/distribution/run";
import { reconcile, smoke } from "../../src/distribution/verification";
import { validate } from "../../src/distribution/workflows";
import { packageBuildTool } from "../../src/tools/package-build";

// Read-only registry exercise. No publishing tool is invoked. Use a trusted reference checkout.
const root = process.env.DEMURELY_RELEASE_ROOT;
describe.skipIf(!root)("Demurely 0.1.0", () => {
  for (const id of ["npm", "pypi"] as const) {
    it(id + " release, installation and fresh build", () =>
      temporary(async (dir) => {
        const ctx = createContext({
          jobs: new JobManager(join(dir, "jobs")),
          confirm: new ConfirmManager({ policy: { mode: "list", entries: ["package_build"] } }),
        });
        const npm = id === "npm";
        const project = discover(ctx, root!).find(
          (p) => p.ecosystem === (npm ? "npm" : "python") && p.name === "demurely",
        );
        expect(project?.version).toBe("0.1.0");
        const src = project!.path;
        guard(ctx, src, id, "demurely");
        const dist = join(root!, "dist");
        const files = readdirSync(dist).filter((f) =>
          npm ? f.endsWith(".tgz") : f.endsWith(".whl") || f.endsWith(".tar.gz"),
        );
        expect(files).toHaveLength(npm ? 1 : 2);
        const items = await review(files.map((f) => join(dist, f)));
        for (const { manifest: m } of items) {
          expect(m.name).toBe("demurely");
          expect(m.version).toBe("0.1.0");
          expect(readFileSync(join(dist, "SHA256SUMS"), "utf8")).toContain(m.sha256 + "  " + m.filename);
        }
        expect((await reconcile(ctx, id, items)).status).toBe("published");
        await smoke(ctx, items, [], new AbortController().signal, id);
        const path = join(dir, "project");
        cpSync(src, path, {
          recursive: true,
          filter: (f) => ![join(src, "node_modules"), join(src, "dist")].includes(f),
        });
        if (npm) symlinkSync(join(src, "node_modules"), join(path, "node_modules"), "dir");
        const result = await packageBuildTool.handler(
          { path, manager: npm ? "npm" : "uv", build_script: npm },
          ctx,
          { toolName: "package_build", async progress() {} },
        );
        expect(result.data?.manifests).toHaveLength(items.length);
      }),
    );
  }
  it("inspects the existing release-asset workflow without modifying it", () => {
    const report = validate(readFileSync(join(root!, ".github/workflows/publish.yml"), "utf8"));
    expect(report.environments).toContain("pypi");
  });
});
