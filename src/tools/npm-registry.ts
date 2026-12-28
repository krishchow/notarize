import { z } from "zod";
import { common, registryAction } from "../distribution/actions";
import { defineTool } from "./types";
export const npmRegistryTool = defineTool({
  name: "npm_registry",
  title: "npm releases",
  mutating: true,
  description:
    "auth_status checks login, availability and status query npm, stage uploads for later approval, stages lists candidates, stage_status resumes an ID, approve verifies staged bytes then requests publication, publish releases directly, verify compares published bytes. For public npm prefer stage. A profile selects GitHub Packages or CodeArtifact with direct publishing only.",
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
      .optional()
      .describe(
        "Release dist-tag. Omit to let npm apply latest, which it refuses for a prerelease or a version below the current latest",
      ),
  },
  handler: (args, ctx, extra) => registryAction(args, ctx, extra, "npm"),
});
