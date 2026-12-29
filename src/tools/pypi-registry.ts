import { z } from "zod";
import { common, registryAction } from "../distribution/actions";
import { fail } from "../distribution/registry";
import { defineTool } from "./types";
export const pypiRegistryTool = defineTool({
  name: "pypi_registry",
  title: "Python package releases",
  mutating: true,
  description:
    "auth_status checks token presence, availability and status query project records, validate runs strict Twine checks, trusted_publisher prepares GitHub settings, publish uploads missing files, verify compares SHA-256 digests. Use a profile for AWS CodeArtifact.",
  input: {
    ...common,
    action: z
      .enum(["auth_status", "availability", "status", "validate", "trusted_publisher", "publish", "verify"])
      .describe("Python operation"),
    destination: z
      .enum(["pypi", "testpypi"])
      .optional()
      .describe("For public releases choose PyPI or TestPyPI. For CodeArtifact pass profile instead."),
    account: z
      .string()
      .regex(/^[\w.-]+$/)
      .optional()
      .describe("Locally verified PyPI token owner label"),
    uploader: z.enum(["uv", "twine"]).default("uv").describe("Local publishing client"),
    repository: z
      .string()
      .regex(/^[\w.-]+\/[\w.-]+$/)
      .optional()
      .describe("GitHub owner/repo"),
    workflow: z
      .string()
      .regex(/^[\w.-]+\.ya?ml$/)
      .optional()
      .describe("Workflow filename, default publish.yml"),
    environment: z
      .string()
      .regex(/^[\w.-]+$/)
      .optional()
      .describe("GitHub environment, defaults to destination"),
  },
  handler: (args, ctx, extra) => {
    if (!!args.profile === !!args.destination)
      fail("Select exactly one Python destination or registry profile.");
    return registryAction(args, ctx, extra, args.destination ?? "pypi");
  },
});
