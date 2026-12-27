import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { parse as toml } from "smol-toml";
import { expandHome } from "../core/config";
import { ToolError } from "../core/result";
import type { ToolContext } from "../tools/types";

export const registries = {
  npm: {
    metadata: "https://registry.npmjs.org/",
    upload: "https://registry.npmjs.org/",
    downloads: ["https://registry.npmjs.org"],
    auth: ["npm", "oidc"],
    tokenEnv: "NPM_TOKEN",
    stage: true,
  },
  pypi: {
    metadata: "https://pypi.org/pypi/",
    upload: "https://upload.pypi.org/legacy/",
    downloads: ["https://files.pythonhosted.org"],
    auth: ["token", "oidc"],
    tokenEnv: "PYPI_TOKEN",
    stage: false,
  },
  testpypi: {
    metadata: "https://test.pypi.org/pypi/",
    upload: "https://test.pypi.org/legacy/",
    downloads: ["https://test-files.pythonhosted.org"],
    auth: ["token", "oidc"],
    tokenEnv: "TESTPYPI_TOKEN",
    stage: false,
  },
};
export type RegistryId = keyof typeof registries;
export type Identity = { name: string; version: string; ecosystem: "npm" | "python" };
export function fail(message: string): never {
  throw new ToolError("Package distribution: " + message);
}
export function normalize(name: string) {
  return name.toLowerCase().replace(/[-_.]+/g, "-");
}
export function indexUrl(id: RegistryId) {
  return new URL("/simple/", registries[id].metadata).href;
}
export function publicUrl(value: string, id: RegistryId) {
  return [registries[id].upload, id === "npm" ? registries.npm.metadata : indexUrl(id)].some(
    (u) => u.replace(/\/$/, "") === value.trim().replace(/\/$/, ""),
  );
}
export function conflict(): never {
  fail(
    "Registry conflict. Review scoped routes, index settings and environment overrides locally before any public lookup.",
  );
}
export function checkConfig(text: string, id: RegistryId, name: string) {
  if (id === "npm" && /^\s*(?:--)?registry\s+["']?https?:/im.test(text)) conflict();
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*["']?((?:@[^: ]+:)?[\w.-]+)["']?\s*[:=]\s*(.*?)\s*$/);
    if (!m) continue;
    const key = id === "npm" ? m[1].toLowerCase() : m[1].toLowerCase().replaceAll("_", "-");
    if (id === "npm") {
      if (key.endsWith(":registry") && name && !name.toLowerCase().startsWith(key.slice(0, -9) + "/"))
        continue;
      if (!/^(?:@.+:)?registry$|^npm(publish)?registryserver$/.test(key)) continue;
    } else if (
      !/^(?:.+\.)?(?:(?:extra-|default-)?index(?:-url)?|publish-url|repository-url|find-links|no-index)$/.test(
        key,
      )
    )
      continue;
    if (!publicUrl(m[2].replace(/^["']|["']$/g, ""), id)) conflict();
  }
  if (id !== "npm" && /^\s*\[\[?\s*tool\.(?:uv\.index|poetry\.source|pdm\.source)/m.test(text)) conflict();
}
export function guard(ctx: ToolContext, path: string, id: RegistryId, name: string) {
  const env = ctx.config.env;
  for (const [key, value] of Object.entries(env)) {
    if (!value) continue;
    if (
      id === "npm"
        ? /^(npm_config_(.*registry|userconfig|globalconfig)|yarn_npm_.*registry_server)$/i.test(key)
        : /^(pip_(.*index.*|find_links|config_file)|uv_(.*index.*|publish_url|config_file)|twine_(repository.*|config_file))$/i.test(
            key,
          )
    ) {
      if (!publicUrl(value, id)) conflict();
    }
  }
  const home = ctx.platform.homeDir;
  const dirs = new Set([
    join(env.XDG_CONFIG_HOME ?? join(home, ".config"), "pip"),
    join(env.XDG_CONFIG_HOME ?? join(home, ".config"), "uv"),
    ...(env.VIRTUAL_ENV ? [env.VIRTUAL_ENV] : []),
    "/etc/uv",
    home,
    join(home, ".config/pip"),
    join(home, ".pip"),
    join(home, "Library/Application Support/pip"),
    join(home, ".config/uv"),
    "/etc",
    "/usr/local/etc",
    "/opt/homebrew/etc",
  ]);
  let dir = realpathSync(expandHome(path, ctx.platform.homeDir));
  if (!statSync(dir).isDirectory()) dir = dirname(dir);
  for (;;) {
    dirs.add(dir);
    if (dirname(dir) === dir) break;
    dir = dirname(dir);
  }
  for (const d of dirs) {
    for (const f of id === "npm"
      ? [".npmrc", "npmrc", ".yarnrc", ".yarnrc.yml", "pnpm-workspace.yaml"]
      : ["pyproject.toml", "uv.toml", "pip.conf", "pip.ini", "setup.cfg", ".pypirc"]) {
      const file = join(d, f);
      if (!existsSync(file)) continue;
      const text = readFileSync(file, "utf8");
      if (f === "pyproject.toml" || f === "uv.toml") {
        let doc: any;
        try {
          doc = toml(text);
        } catch {
          conflict();
        }
        const uv = f === "uv.toml" ? doc : doc.tool?.uv;
        if (uv?.index || doc.tool?.poetry?.source || doc.tool?.pdm?.source) conflict();
        for (const k of ["index-url", "extra-index-url", "default-index", "publish-url", "find-links"]) {
          if (uv?.[k] !== undefined && (typeof uv[k] !== "string" || !publicUrl(uv[k], id))) conflict();
        }
        if (
          doc.project?.name &&
          normalize(doc.project.name) === normalize(name) &&
          doc.project.classifiers?.some((v: string) => v.startsWith("Private ::"))
        )
          conflict();
      }
      checkConfig(
        f === ".pypirc" ? text.replace(/^\s*repository\s*=/gim, "repository-url=") : text,
        id,
        name,
      );
    }
    if (id === "npm" && existsSync(join(d, "package.json"))) {
      let pkg: { name?: string; private?: boolean; publishConfig?: { registry?: string; access?: string } };
      try {
        pkg = JSON.parse(readFileSync(join(d, "package.json"), "utf8"));
      } catch {
        conflict();
      }
      const config = pkg.publishConfig;
      if (pkg.name === name && (pkg.private || config?.access === "restricted")) conflict();
      if (Object.keys(config ?? {}).some((k) => k.endsWith(":registry"))) conflict();
      if (config?.registry && !publicUrl(config.registry, id)) conflict();
    }
  }
}
