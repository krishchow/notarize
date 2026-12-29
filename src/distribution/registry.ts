import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { parse as toml } from "smol-toml";
import { expandHome } from "../core/config";
import { ToolError } from "../core/result";
import type { ToolContext } from "../tools/types";
import type { Profile } from "./profiles";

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
/** A destination, or "python" before one is chosen: either public Python index is acceptable routing. */
export type RouteId = RegistryId | "python" | Profile;
function npmRoute(id: RouteId) {
  return typeof id === "object" ? id.format === "npm" : id === "npm";
}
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
/** A configured URL without its credentials: `aws codeartifact login` writes https://aws:<token>@host/... */
function withoutUserinfo(value: string) {
  try {
    const url = new URL(value.trim());
    url.username = "";
    url.password = "";
    return url.href;
  } catch {
    return value.trim();
  }
}
export function matchesRoute(value: string, id: RouteId): boolean {
  if (typeof id === "object")
    return [
      id.endpoint,
      id.alias,
      id.mirror ? "https://npm.pkg.github.com/" : undefined,
      id.format === "pypi" ? id.endpoint + "simple/" : undefined,
    ].some((url) => url && url.replace(/\/$/, "") === withoutUserinfo(value).replace(/\/$/, ""));
  if (id === "python") return matchesRoute(value, "pypi") || matchesRoute(value, "testpypi");
  return [registries[id].upload, npmRoute(id) ? registries.npm.metadata : indexUrl(id)].some(
    (u) => u.replace(/\/$/, "") === value.trim().replace(/\/$/, ""),
  );
}
/**
 * Public Python installs always resolve from pypi.org, whatever the upload destination, so an index
 * setting may name either public index. Only an upload setting is bound to the selected destination.
 */
function installRoute(id: RouteId, upload: boolean): RouteId {
  return typeof id === "string" && !npmRoute(id) && !upload ? "python" : id;
}
export function conflict(): never {
  fail(
    "Registry conflict. Review scoped routes, index settings and environment overrides locally before any registry lookup.",
  );
}
export function checkConfig(text: string, id: RouteId, name: string) {
  if (npmRoute(id) && /^\s*(?:--)?registry\s+["']?https?:/im.test(text)) conflict();
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*["']?((?:@[^: ]+:)?[\w.-]+)["']?\s*[:=]\s*(.*?)\s*$/);
    if (!m) continue;
    const key = npmRoute(id) ? m[1].toLowerCase() : m[1].toLowerCase().replaceAll("_", "-");
    if (npmRoute(id)) {
      if (key.endsWith(":registry") && name && !name.toLowerCase().startsWith(key.slice(0, -9) + "/"))
        continue;
      if (!/^(?:@.+:)?registry$|^npm(?:registryserver|publishregistry)$/.test(key)) continue;
      // Under a profile, restating npm's own default registry routes nothing: it equals having no line.
      if (
        typeof id === "object" &&
        /^(?:registry|npmregistryserver)$/.test(key) &&
        matchesRoute(m[2].replace(/^["']|["']$/g, ""), "npm")
      )
        continue;
    } else if (
      !/^(?:.+\.)?(?:(?:extra-|default-)?index(?:-url)?|publish-url|repository-url|find-links|no-index)$/.test(
        key,
      )
    )
      continue;
    if (
      !matchesRoute(
        m[2].replace(/^["']|["']$/g, ""),
        installRoute(id, /(?:publish|repository)-url$/.test(key)),
      )
    )
      conflict();
  }
  if (!npmRoute(id) && /^\s*\[\[?\s*tool\.(?:uv\.index|poetry\.source|pdm\.source)/m.test(text)) conflict();
}
/**
 * pyproject.toml or uv.toml. Declared uv indexes are read entry by entry: every URL must be a public
 * Python index, and the publish-url of one that is not `explicit` must be the selected destination.
 * `lenient` is for files inside archives, where unparsable TOML falls back to the line check.
 */
export function checkToml(text: string, id: RouteId, name: string, uvFile = false, lenient = false) {
  let doc: any;
  try {
    doc = toml(text);
  } catch {
    if (lenient) return checkConfig(text, id, name);
    conflict();
  }
  const uv = uvFile ? doc : doc.tool?.uv;
  if (doc.tool?.poetry?.source || doc.tool?.pdm?.source) conflict();
  if (uv?.index !== undefined) {
    if (!Array.isArray(uv.index)) conflict();
    for (const entry of uv.index) {
      const publish = entry?.["publish-url"];
      const upload = entry?.explicit === true ? installRoute(id, false) : id;
      if (
        typeof entry?.url !== "string" ||
        !matchesRoute(entry.url, installRoute(id, false)) ||
        (publish !== undefined && (typeof publish !== "string" || !matchesRoute(publish, upload)))
      )
        conflict();
    }
  }
  for (const k of ["index-url", "extra-index-url", "default-index", "publish-url", "find-links"]) {
    if (
      uv?.[k] !== undefined &&
      (typeof uv[k] !== "string" || !matchesRoute(uv[k], installRoute(id, k === "publish-url")))
    )
      conflict();
  }
  if (
    typeof id === "string" &&
    doc.project?.name &&
    normalize(doc.project.name) === normalize(name) &&
    doc.project.classifiers?.some((v: string) => v.startsWith("Private ::"))
  )
    conflict();
  // The index tables were checked above; every other line still gets the generic check.
  const header = uvFile ? /^\s*\[\[\s*index\s*\]\]/ : /^\s*\[\[\s*tool\.uv\.index\s*\]\]/;
  let skip = false;
  const rest = text.split(/\r?\n/).filter((line) => {
    if (/^\s*\[/.test(line)) skip = header.test(line);
    return !skip;
  });
  checkConfig(rest.join("\n"), id, name);
}
/** ~/.pypirc may name both public indexes: each `repository` must be public, and match its own section. */
function checkPypirc(text: string, id: RouteId, name: string) {
  let section = "";
  for (const line of text.split(/\r?\n/)) {
    const head = line.match(/^\s*\[([^\]]+)\]/);
    if (head) section = head[1].trim().toLowerCase();
    const m = line.match(/^\s*repository\s*[:=]\s*(.*?)\s*$/i);
    if (
      m &&
      !matchesRoute(
        m[1],
        typeof id === "object" ? id : section === "pypi" || section === "testpypi" ? section : "python",
      )
    )
      conflict();
  }
  checkConfig(text, id, name);
}
function checkFile(kind: string, text: string, id: RouteId, name: string) {
  if (kind === "pyproject.toml" || kind === "uv.toml") checkToml(text, id, name, kind === "uv.toml");
  else if (kind === ".pypirc") checkPypirc(text, id, name);
  else checkConfig(text, id, name);
}
export function guard(ctx: ToolContext, path: string, id: RouteId, name: string) {
  const env = ctx.config.env;
  const home = ctx.platform.homeDir;
  for (const [key, value] of Object.entries(env)) {
    if (!value) continue;
    // These name a configuration file, not a registry: check what the file routes to.
    const kind = npmRoute(id)
      ? /^npm_config_(userconfig|globalconfig)$/i.test(key) && "npmrc"
      : (key.match(/^(pip|uv|twine)_config_file$/i)?.[1].toLowerCase() ?? false);
    if (kind) {
      const file = expandHome(value, home);
      if (!existsSync(file)) continue;
      let text: string;
      try {
        text = readFileSync(file, "utf8");
      } catch {
        conflict();
      }
      checkFile(kind === "uv" ? "uv.toml" : kind === "twine" ? ".pypirc" : kind, text, id, name);
    } else if (
      npmRoute(id)
        ? /^(npm_config_.*registry|yarn_npm_(.*registry_server|publish_registry))$/i.test(key)
        : /^(pip_(.*index.*|find_links)|uv_(.*index.*|publish_url)|twine_repository.*)$/i.test(key)
    ) {
      if (
        typeof id === "object" &&
        /^(npm_config_registry|yarn_npm_registry_server)$/i.test(key) &&
        matchesRoute(value, "npm")
      )
        continue;
      if (!matchesRoute(value, installRoute(id, /^(uv_publish_url|twine_repository.*)$/i.test(key))))
        conflict();
    }
  }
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
    for (const f of npmRoute(id)
      ? [".npmrc", "npmrc", ".yarnrc", ".yarnrc.yml", "pnpm-workspace.yaml"]
      : ["pyproject.toml", "uv.toml", "pip.conf", "pip.ini", "setup.cfg", ".pypirc"]) {
      const file = join(d, f);
      if (!existsSync(file)) continue;
      checkFile(f, readFileSync(file, "utf8"), id, name);
    }
    if (npmRoute(id) && existsSync(join(d, "package.json"))) {
      let pkg: { name?: string; private?: boolean; publishConfig?: { registry?: string; access?: string } };
      try {
        pkg = JSON.parse(readFileSync(join(d, "package.json"), "utf8"));
      } catch {
        conflict();
      }
      const config = pkg.publishConfig;
      if (
        pkg.name === name &&
        (pkg.private ||
          (typeof id === "object" ? config?.access === "public" : config?.access === "restricted"))
      )
        conflict();
      if (Object.keys(config ?? {}).some((k) => k.endsWith(":registry"))) conflict();
      if (config?.registry && !matchesRoute(config.registry, id)) conflict();
    }
  }
}
