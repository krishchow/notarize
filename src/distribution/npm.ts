import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ok } from "../core/exec";
import type { ToolContext } from "../tools/types";
import { digest } from "./manifest";
import { fail, type RegistryId, registries } from "./registry";
import { isolated, LONG_RUN, temporary } from "./run";
import { stageId } from "./state";
export type Credentials = { token_env?: string; demurely_ref?: string };
export async function credential(ctx: ToolContext, id: RegistryId, args: Credentials) {
  const env = ctx.config.env;
  const key = args.token_env ?? registries[id].tokenEnv;
  let value = env[key];
  if (args.demurely_ref) {
    // A keyring lookup needs the real home: macOS finds the login keychain through HOME.
    const r = await temporary((dir) => {
      const opts = isolated(dir);
      return ctx.runner.run("demurely", ["--keyring", "resolve", args.demurely_ref!], {
        ...opts,
        env: { ...opts.env, HOME: ctx.platform.homeDir },
      });
    });
    if (!ok(r)) fail("Demurely could not resolve the keyring reference.");
    value = r.stdout.trim();
  } else if (!args.token_env && !value && id === "npm") {
    const file = join(ctx.platform.homeDir, ".npmrc");
    if (existsSync(file)) {
      const raw = readFileSync(file, "utf8").match(
        /^\s*\/\/registry\.npmjs\.org\/:_authToken\s*=\s*([^\s]+)\s*$/m,
      )?.[1];
      value = raw?.replace(/\$\{(\w+)\}/g, (_, k) => env[k] ?? "");
    }
  }
  if (value && !(id === "npm" ? /^(?:npm_|[a-f0-9-]{36}$)[\w.-]*$/ : /^pypi-[\w=-]+$/).test(value))
    fail("Unexpected token format. Use a registry token reference.");
  return value;
}
export async function npm(
  ctx: ToolContext,
  dir: string,
  token: string,
  argv: string[],
  signal?: AbortSignal,
) {
  const opts = isolated(dir, dir, signal, argv.includes("publish") ? LONG_RUN : undefined);
  writeFileSync(opts.env.NPM_CONFIG_USERCONFIG, "//registry.npmjs.org/:_authToken=" + "$" + "{NPM_TOKEN}\n", {
    mode: 0o600,
  });
  const r = await ctx.runner.run(
    "npm",
    [...argv, "--registry=" + registries.npm.upload, "--ignore-scripts", "--json"],
    { ...opts, env: { ...opts.env, NPM_TOKEN: token }, secrets: [token] },
  );
  if (r.spawnError) fail("npm could not be started. Check that npm is on the MCP server's PATH.");
  if (!ok(r))
    fail(
      "npm command failed or session expired. Run npm login locally. Complete approval and 2FA on npmjs.com, then retry verify. Never send credentials or approval links.",
    );
  if (argv[1] === "approve" || argv[1] === "download" || argv[0] === "publish") return;
  try {
    return JSON.parse(r.stdout);
  } catch {
    fail("Unexpected npm response. Check stages and status before retrying.");
  }
}
export async function who(ctx: ToolContext, token: string) {
  const account = await temporary((dir) => npm(ctx, dir, token, ["whoami"]));
  if (typeof account !== "string" || !/^[a-zA-Z0-9_.-]+$/.test(account) || account.includes(token))
    fail("Cannot resolve npm account.");
  return account;
}
export function stages(data: any) {
  return (Array.isArray(data) ? data : [data]).map((s) => ({
    id: stageId(s.id),
    name: String(s.packageName).match(/^(?:@[\w.-]+\/)?[\w.-]+$/)?.[0],
    version: String(s.version).match(/^[\w.+-]+$/)?.[0],
    tag: String(s.tag).match(/^[\w.-]+$/)?.[0],
    status: String(s.status).match(/^[a-z_-]+$/i)?.[0],
  }));
}
export async function verifyStage(
  ctx: ToolContext,
  token: string,
  id: string,
  name: string,
  version: string,
  tag: string,
  sha: string,
) {
  await temporary(async (dir) => {
    const [view] = stages(await npm(ctx, dir, token, ["stage", "view", id]));
    if (view.id !== id || view.name !== name || view.version !== version || view.tag !== tag)
      fail("Stage identity or tag changed.");
    await npm(ctx, dir, token, ["stage", "download", id]);
    const file = join(dir, name.replace(/^@/, "").replace("/", "-") + "-" + version + "-" + id + ".tgz");
    if (digest(readFileSync(file)) !== sha) fail("Staged tarball differs from the reviewed artifact.");
  });
}
