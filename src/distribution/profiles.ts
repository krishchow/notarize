import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import type { ToolContext } from "../tools/types";
import { digest } from "./manifest";
import { fail, normalize } from "./registry";

export const registryProfile = z
  .string()
  .regex(/^[a-zA-Z0-9][\w.-]{0,63}$/)
  .optional()
  .describe(
    "Named profile in ~/.notarize/registries.json. Required for GitHub Packages or AWS CodeArtifact. Never pass credentials.",
  );
const label = z.string().regex(/^[a-zA-Z0-9][\w.-]*$/);
const envKey = z.string().regex(/^[A-Za-z_]\w*$/);
const policy = {
  packages: z.array(z.string().min(1)).min(1),
  publish: z.boolean().default(false),
};
const schema = z.discriminatedUnion("provider", [
  z
    .object({
      ...policy,
      provider: z.literal("github"),
      format: z.literal("npm"),
      owner: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
      token_env: envKey,
      write_token_env: envKey.optional(),
      repository: z
        .string()
        .regex(/^[\w.-]+\/[\w.-]+$/)
        .optional(),
    })
    .strict(),
  z
    .object({
      ...policy,
      provider: z.literal("codeartifact"),
      format: z.enum(["npm", "pypi"]),
      domain: z.string().regex(/^[a-z][a-z0-9-]{0,48}[a-z0-9]$/),
      owner: z.string().regex(/^\d{12}$/),
      region: z.string().regex(/^[a-z]{2}(-[a-z]+)+-\d+$/),
      repository: label,
      aws_profile: label.optional(),
      write_aws_profile: label.optional(),
      mirror_from_github: label.optional(),
      npm_alias: z
        .string()
        .regex(/^https:\/\/[a-z0-9.-]+\/npm\/[\w.-]+\/$/)
        .optional(),
    })
    .strict(),
]);
export function profile(ctx: ToolContext, key: string) {
  const file = join(ctx.platform.homeDir, ".notarize", "registries.json");
  try {
    const info = lstatSync(file);
    if (!info.isFile() || info.mode & 0o077 || info.uid !== process.getuid?.() || info.size > 65536)
      throw Error();
    const raw = JSON.parse(readFileSync(file, "utf8"));
    if (!Object.hasOwn(raw, key)) throw Error();
    const config = schema.parse(raw[key]);
    const endpoint =
      config.provider === "github"
        ? "https://npm.pkg.github.com/"
        : "https://" +
          config.domain +
          "-" +
          config.owner +
          ".d.codeartifact." +
          config.region +
          ".amazonaws.com/" +
          config.format +
          "/" +
          config.repository +
          "/";
    const mirror = config.provider === "codeartifact" ? config.mirror_from_github : undefined;
    if (mirror && config.format !== "npm") throw Error();
    const alias = config.provider === "codeartifact" ? config.npm_alias : undefined;
    if (
      alias &&
      (config.format !== "npm" ||
        !alias.endsWith("/npm/" + config.repository + "/") ||
        new URL(alias).href !== alias)
    )
      throw Error();
    if (
      config.provider === "github" &&
      config.repository &&
      !config.repository.toLowerCase().startsWith(config.owner + "/")
    )
      throw Error();
    return {
      key,
      config,
      endpoint,
      alias,
      mirror,
      format: config.format,
      revision: digest(JSON.stringify(config)),
    };
  } catch {
    fail("Missing or invalid registry profile. Check ~/.notarize/registries.json, ownership and mode 0600.");
  }
}
export type Profile = ReturnType<typeof profile>;
export function authorize(target: Profile, name: string, npm: boolean) {
  const c = target.config;
  if ((c.format === "npm") !== npm) fail("Profile format does not match the package.");
  if (npm) {
    if (
      !/^(?:@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/.test(name) ||
      name !== name.toLowerCase() ||
      (target.mirror && !name.startsWith("@")) ||
      (c.provider === "github" && !name.startsWith("@" + c.owner + "/")) ||
      !c.packages.includes(name)
    )
      fail("Package or owner is outside the registry profile.");
  } else if (
    !/^[a-z0-9]([a-z0-9_.-]*[a-z0-9])?$/i.test(name) ||
    !c.packages.some((p) => normalize(p) === normalize(name))
  )
    fail("Project is outside the registry profile.");
}
