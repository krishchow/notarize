import { statSync } from "node:fs";
import { expandHome } from "../core/config";
import { snapshot } from "../distribution/artifacts";
import { discover } from "../distribution/manifest";
import { profile, registryProfile } from "../distribution/profiles";
import { defineTool, pathArg } from "./types";
export const packageInspectTool = defineTool({
  name: "package_inspect",
  title: "Inspect package sources or artifacts",
  description:
    "Discover npm workspaces and Python projects recursively or read one .tgz, .whl or .tar.gz. No project code runs. Source trees report a file count and up to 100 candidate files per project; archives show exact contents.",
  input: { profile: registryProfile, path: pathArg("Project root or archive") },
  async handler({ path, profile: key }, ctx) {
    const target = key ? profile(ctx, key) : undefined;
    path = expandHome(path, ctx.platform.homeDir);
    if (statSync(path).isFile()) {
      const { manifest } = await snapshot(path, target);
      return {
        summary: "Inspected " + manifest.filename,
        data: { manifest },
        next_steps: ["Check issues and included files before package_verify."],
      };
    }
    // A source tree can hold tens of thousands of files, repeated for nested workspaces: count them
    // and show a sample. Flagged paths are named in issues. The exact list comes from the archive.
    const projects = discover(ctx, path, target).map(({ files, ...project }) => ({
      ...project,
      file_count: files.length,
      files: files.slice(0, 100),
      files_truncated: files.length > 100,
    }));
    return {
      summary: "Found " + projects.length + " projects.",
      data: { projects },
      next_steps: ["Select one project directory for package_build."],
    };
  },
});
