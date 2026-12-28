import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { valid } from "semver";
import { parse } from "smol-toml";
import { parse as yaml } from "yaml";
import type { ToolContext } from "../tools/types";
import type { Profile } from "./profiles";
import { checkConfig, checkToml, fail, guard, type Identity, matchesRoute } from "./registry";
export function digest(bytes: Buffer | string) {
  return createHash("sha256").update(bytes).digest("hex");
}
export interface Package extends Identity {
  path: string;
  license?: string;
  entries: string[];
  dependencies: string[];
  build: string[];
  files: string[];
  issues: string[];
  workspaces?: string[];
  library: boolean;
}
const sensitive =
  /(^|\/)(?:\.env(?:\..+)?|\.npmrc|\.pypirc|\.git|id_rsa|id_ed25519|credentials(?:\.json)?|[^/]+\.(?:pem|p8|p12|key|jks))($|\/)/i;
export const MALFORMED = "Malformed package metadata";
function strings(value: unknown): string[] {
  if (typeof value === "string") return [value];
  return value && typeof value === "object" ? Object.values(value).flatMap(strings) : [];
}
export function analyze(path: string, doc: any, files: string[], python = false, target?: Profile): Package {
  const p = python ? (doc.project ?? doc.tool?.poetry ?? {}) : doc;
  const name = String(p.name ?? ""),
    version = String(p.version ?? "");
  const issues: string[] = [];
  if (
    !(
      python ? /^[a-z0-9](?:[a-z0-9_.-]*[a-z0-9])?$/i : /^(?:@[a-z0-9][a-z0-9_.-]*\/)?[a-z0-9][a-z0-9_.-]*$/
    ).test(name)
  )
    issues.push("Invalid or missing name");
  if (python ? !/^[0-9][a-z0-9.+!_-]*$/i.test(version) : !valid(version))
    issues.push("Invalid, dynamic or missing version");
  const entries =
    typeof p.bin === "string"
      ? [name.split("/").pop()!]
      : Object.keys(python ? (p.scripts ?? {}) : (p.bin ?? {}));
  if (entries.some((x) => !/^[_a-z0-9][\w.-]*$/i.test(x))) issues.push("Invalid executable name");
  const flagged = files.filter((f) => sensitive.test(f));
  if (flagged.length)
    issues.push(
      "Sensitive file present: " +
        flagged.slice(0, 5).join(", ") +
        (flagged.length > 5 ? " and " + (flagged.length - 5) + " more" : ""),
    );
  if (
    p.private ||
    (target ? p.publishConfig?.access === "public" : p.publishConfig?.access === "restricted") ||
    (!target && p.classifiers?.some((s: string) => s.startsWith("Private ::")))
  )
    issues.push(target ? "Package disallows private publishing" : "Private package");
  if (
    (p.publishConfig &&
      Object.keys(p.publishConfig).some(
        (k) => !["access", "registry", "tag", "provenance", "directory", "executableFiles"].includes(k),
      )) ||
    (p.publishConfig?.registry && !matchesRoute(p.publishConfig.registry, target ?? "npm"))
  )
    issues.push("Registry conflict in publishConfig");
  if (!python) {
    const exports = strings(p.exports);
    if (exports.some((s) => !s.startsWith("./") || s.includes("../"))) issues.push("Invalid exports");
    const missing = new Set<string>();
    for (const target of new Set([...exports, ...strings(p.bin)])) {
      const f = target.replace(/^\.\//, "");
      if (
        !files.some(
          (x) =>
            x === f || (f.includes("*") && x.startsWith(f.split("*")[0]) && x.endsWith(f.split("*").at(-1)!)),
        )
      )
        missing.add(f);
    }
    // main and types resolve like a require(): the file, the file plus an extension, or a directory index.
    for (const [field, extensions] of [
      ["main", [".js", ".json", ".node"]],
      ["types", [".d.ts"]],
    ] as const)
      for (const target of strings(p[field])) {
        const f = target.replace(/^\.\//, "").replace(/\/$/, "");
        const base = f === "." ? "" : f;
        const index = (base ? base + "/" : "") + "index";
        if (
          !files.includes(base) &&
          !extensions.some((e) => files.includes(base + e) || files.includes(index + e))
        )
          missing.add(f);
      }
    for (const f of missing) issues.push("Missing output " + f.replace(/.*:.*|.*\?.*/, "[redacted]"));
  }
  const dependencies = python
    ? [
        ...(Array.isArray(p.dependencies) ? p.dependencies : Object.keys(p.dependencies ?? {})),
        ...Object.values(p["optional-dependencies"] ?? {}).flat(),
      ]
    : Object.keys({ ...p.dependencies, ...p.peerDependencies, ...p.optionalDependencies });
  const build = python
    ? [doc["build-system"]?.["build-backend"] ?? "default backend", ...(doc["build-system"]?.requires ?? [])]
    : [p.packageManager, p.engines?.node, p.scripts?.build ? "build script" : null].filter(Boolean);
  const safe = (s: unknown) => String(s).replace(/(?:\w+:\/\/|git@).*/, "[reference]");
  return {
    path,
    name,
    version,
    ecosystem: python ? "python" : "npm",
    license: safe(p.license?.text ?? p.license?.file ?? p.license ?? "unspecified"),
    entries,
    dependencies: dependencies.map(safe),
    build: build.map(safe),
    files,
    issues,
    workspaces: p.workspaces?.packages ?? p.workspaces,
    // Only something Node can resolve: a types-only or asset-only package has nothing to import.
    library: python || !!(p.main || p.exports || files.includes("index.js")),
  };
}
export function parseProject(path: string, text: string, files: string[], python: boolean, target?: Profile) {
  try {
    return analyze(path, python ? parse(text) : JSON.parse(text), files, python, target);
  } catch {
    fail("Malformed package metadata. Review package.json or pyproject.toml.");
  }
}
export function discover(ctx: ToolContext, root: string, target?: Profile) {
  const paths: string[] = [],
    files: string[] = [];
  function walk(dir: string, depth: number) {
    if (depth > 40 || files.length > 50000) fail("Select a smaller project directory.");
    for (const item of readdirSync(dir, { withFileTypes: true })) {
      const file = join(dir, item.name);
      if (
        item.isDirectory() &&
        !["node_modules", ".git", ".venv", "venv", "__pycache__", ".tox", ".yarn", ".cache"].includes(
          item.name,
        )
      )
        walk(file, depth + 1);
      if (item.isFile()) {
        files.push(file);
        if (
          ["package.json", "pyproject.toml", "setup.py", "setup.cfg"].includes(item.name) &&
          !paths.includes(dir)
        )
          paths.push(dir);
      }
    }
  }
  walk(realpathSync(root), 0);
  const projects: Package[] = [];
  for (const path of paths) {
    for (const python of [false, true]) {
      const file = join(path, python ? "pyproject.toml" : "package.json");
      const legacy =
        python && !existsSync(file) && ["setup.py", "setup.cfg"].some((f) => existsSync(join(path, f)));
      if (!legacy && (!existsSync(file) || !statSync(file).isFile())) continue;
      const own = files.filter((f) => f.startsWith(path + "/")).map((f) => relative(path, f));
      let project: Package;
      try {
        project = parseProject(path, legacy ? "" : readFileSync(file, "utf8"), own, python, target);
      } catch {
        // One unreadable manifest, such as a test fixture, must not hide the other projects.
        project = analyze(path, {}, own, python, target);
        project.issues = [MALFORMED + ": " + (python ? "pyproject.toml" : "package.json")];
      }
      if (!python && existsSync(join(path, "pnpm-workspace.yaml"))) {
        try {
          const packages = yaml(readFileSync(join(path, "pnpm-workspace.yaml"), "utf8"), {
            maxAliasCount: 10,
          })?.packages;
          if (Array.isArray(packages)) project.workspaces = packages.filter((s) => typeof s === "string");
        } catch {
          project.issues.push("Malformed pnpm workspace");
        }
      }
      try {
        guard(ctx, path, target ?? (python ? "python" : "npm"), project.name);
      } catch {
        project.issues.push("Registry conflict or unreadable configuration");
      }
      projects.push(project);
    }
  }
  return projects;
}
export function validateArchiveConfig(
  name: string,
  data: Buffer,
  python: boolean,
  packageName: string,
  target?: Profile,
) {
  // An archive has no destination yet: either public Python index is acceptable routing.
  const id = target ?? (python ? "python" : "npm");
  if (python && /(?:^|\/)(?:pyproject|uv)\.toml$/.test(name))
    checkToml(data.toString(), id, packageName, name.endsWith("uv.toml"), true);
  else if (/(?:^|\/)(?:pyproject\.toml|pip\.conf|uv\.toml|setup\.cfg|\.yarnrc\.yml|\.npmrc)$/.test(name))
    checkConfig(data.toString(), id, packageName);
}
export function bounded(path: string) {
  if (!statSync(path).isFile() || statSync(path).size > 128 * 1024 * 1024)
    fail("Expected a regular file under 128 MiB.");
  return readFileSync(path);
}
