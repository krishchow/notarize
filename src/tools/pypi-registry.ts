import { z } from "zod";
import { common, registryAction } from "../distribution/actions";
import { defineTool } from "./types";
export const pypiRegistryTool = defineTool({
  name: "pypi_registry",
  title: "Python package releases",
  mutating: true,
  description:
    "auth_status checks token presence, availability and status query project records, validate runs strict Twine checks, trusted_publisher prepares GitHub settings, publish uploads missing files, verify compares downloaded bytes.",
  input: {
    ...common,
    action: z
      .enum(["auth_status", "availability", "status", "validate", "trusted_publisher", "publish", "verify"])
      .describe("Python operation"),
    destination: z.enum(["pypi", "testpypi"]).describe("Explicit Python destination"),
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
  handler: (args, ctx, extra) => registryAction(args, ctx, extra, args.destination),
});
