import { statSync } from "node:fs";
import { expandHome } from "../core/config";
import { snapshot } from "../distribution/artifacts";
import { discover } from "../distribution/manifest";
import { defineTool, pathArg } from "./types";
export const packageInspectTool = defineTool({
  name: "package_inspect",
  title: "Inspect package sources or artifacts",
  description:
    "Discover npm workspaces and Python projects recursively or read one .tgz, .whl or .tar.gz. No project code runs. Source files are candidates; archives show exact contents.",
  input: { path: pathArg("Project root or archive") },
  async handler({ path }, ctx) {
    path = expandHome(path, ctx.platform.homeDir);
    if (statSync(path).isFile()) {
      const { manifest } = await snapshot(path);
      return {
        summary: "Inspected " + manifest.filename,
        data: { manifest },
        next_steps: ["Check issues and included files before package_verify."],
      };
    }
    const projects = discover(ctx, path);
    return {
      summary: "Found " + projects.length + " projects.",
      data: { projects },
      next_steps: ["Select one project directory for package_build."],
    };
  },
});
