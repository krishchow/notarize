import { z } from "zod";
import { common, registryAction } from "../distribution/actions";
import { defineTool } from "./types";
export const npmRegistryTool = defineTool({
  name: "npm_registry",
  title: "Public npm releases",
  mutating: true,
  description:
    "auth_status checks login, availability and status query npm, stage uploads for later approval, stages lists candidates, stage_status resumes an ID, approve verifies staged bytes then requests publication, publish releases directly, verify compares published bytes. Prefer stage for first releases.",
  input: {
    ...common,
    action: z
      .enum([
        "auth_status",
        "availability",
        "status",
        "stage",
        "stages",
        "stage_status",
        "approve",
        "publish",
        "verify",
      ])
      .describe("npm operation"),
    stage_id: z.string().uuid().optional().describe("Defaults to saved stage for this version"),
    tag: z
      .string()
      .regex(/^[a-zA-Z][\w.-]*$/)
      .default("latest")
      .describe("Public dist-tag"),
  },
  handler: (args, ctx, extra) => registryAction(args, ctx, extra, "npm"),
});
