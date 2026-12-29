import { writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { gunzipSync } from "node:zlib";
import { extract } from "tar-stream";
import { readZip } from "../chrome/zip";
import { ToolError } from "../core/result";
import { analyze, bounded, digest, type Package, parseProject, validateArchiveConfig } from "./manifest";
import type { Profile } from "./profiles";
import { fail, normalize } from "./registry";

export interface Artifact extends Package {
  filename: string;
  size: number;
  sha256: string;
  file_count: number;
}
export type Snapshot = { manifest: Artifact; bytes: Buffer };
async function unpack(bytes: Buffer, wheel: boolean, python: boolean) {
  const limit = 128 * 1024 * 1024;
  const files = new Map<string, Buffer>();
  let total = 0;
  function add(name: string, data: Buffer) {
    if (
      !name ||
      name.startsWith("/") ||
      name.includes("\\") ||
      name.split("/").some((p) => [".", "..", ""].includes(p)) ||
      /[\x00-\x1f]/.test(name) ||
      files.has(name) ||
      files.size >= 20000 ||
      total + data.length > limit
    )
      fail("Unsafe archive path, duplicate file or oversized archive.");
    total += data.length;
    files.set(name, data);
  }
  if (wheel) {
    for (const e of readZip(bytes)) if (!e.isDirectory) add(e.name, e.data(limit - total));
  } else {
    const tar = extract();
    tar.end(gunzipSync(bytes, { maxOutputLength: limit }));
    const roots = new Set<string>();
    for await (const entry of tar) {
      const { type, name } = entry.header;
      if (type === "directory") {
        entry.resume();
        continue;
      }
      if (type !== "file" || !name.includes("/") || /^(?:\.{0,2})\//.test(name))
        fail("Unsupported archive member.");
      roots.add(name.split("/")[0]);
      const chunks: Buffer[] = [];
      for await (const c of entry) chunks.push(c as Buffer);
      add(name.slice(name.indexOf("/") + 1), Buffer.concat(chunks));
    }
    if (roots.size !== 1 || (!python && !roots.has("package"))) fail("Unexpected package archive root.");
  }
  return files;
}
function pythonProject(path: string, files: Map<string, Buffer>, wheel: boolean, target?: Profile) {
  const keys = [...files.keys()];
  const metadata = keys.filter((f) => (wheel ? /^[^/]+\.dist-info\/METADATA$/.test(f) : f === "PKG-INFO"));
  if (metadata.length !== 1) fail("Missing or ambiguous Python metadata.");
  const headers = files
    .get(metadata[0])!
    .toString()
    .split(/\r?\n\r?\n/)[0]
    .split(/\r?\n/);
  const values = (key: string) =>
    headers.filter((h) => h.startsWith(key + ":")).map((h) => h.slice(key.length + 1).trim());
  const scripts =
    files
      .get(metadata[0].replace(/METADATA$/, "entry_points.txt"))
      ?.toString()
      .split("[console_scripts]")[1]
      ?.split("[")[0]
      .split(/\r?\n/)
      .filter((l) => l.includes("="))
      .map((l) => l.split("=")[0].trim()) ?? [];
  const p = analyze(
    path,
    {
      project: {
        name: values("Name")[0],
        version: values("Version")[0],
        license: values("License-Expression")[0] ?? values("License")[0],
        dependencies: values("Requires-Dist"),
        classifiers: values("Classifier"),
        scripts: Object.fromEntries(scripts.map((s) => [s, true])),
      },
    },
    keys,
    true,
    target,
  );
  if (values("Name").length !== 1 || values("Version").length !== 1)
    p.issues.push("Ambiguous Python identity");
  if (files.has("pyproject.toml")) {
    const src = parseProject(path, files.get("pyproject.toml")!.toString(), keys, true, target);
    if ((src.name && normalize(src.name) !== normalize(p.name)) || (src.version && src.version !== p.version))
      p.issues.push("Inconsistent Python metadata");
    p.build = src.build;
    p.entries = src.entries;
  }
  const stem = basename(path).split("-");
  if (wheel && (stem.length < 5 || !metadata[0].startsWith(stem[0] + "-" + stem[1] + ".dist-info/")))
    p.issues.push("Wheel metadata directory disagrees with filename");
  if (
    wheel
      ? normalize(stem[0]) !== normalize(p.name) || stem[1] !== p.version
      : !basename(path).endsWith("-" + p.version + ".tar.gz") ||
        normalize(basename(path).slice(0, -(p.version.length + 8))) !== normalize(p.name)
  )
    p.issues.push("Filename disagrees with metadata");
  return p;
}
export async function snapshot(path: string, target?: Profile): Promise<Snapshot> {
  path = resolve(path);
  const bytes = bounded(path),
    filename = basename(path);
  const wheel = path.endsWith(".whl"),
    python = wheel || path.endsWith(".tar.gz");
  if (!/^[a-zA-Z0-9_][\w.+!-]*\.(tgz|whl|tar\.gz)$/.test(filename))
    fail("Expected a .tgz, .whl or .tar.gz filename.");
  try {
    const files = await unpack(bytes, wheel, python);
    const p = python
      ? pythonProject(path, files, wheel, target)
      : parseProject(path, files.get("package.json")!.toString(), [...files.keys()], false, target);
    for (const [name, data] of files) validateArchiveConfig(name, data, python, p.name, target);
    // Identity, digest and blockers first and the file list last: a long list must not push them
    // out of a truncated text result.
    const { files: list, ...rest } = p;
    const head = { filename, size: bytes.length, sha256: digest(bytes), issues: p.issues };
    return { bytes, manifest: { ...head, ...rest, file_count: list.length, files: list } };
  } catch (e) {
    if (e instanceof ToolError && e.message.startsWith("Package distribution:")) throw e;
    fail("Malformed or unsupported package archive.");
  }
}
export async function review(paths: string[], target?: Profile) {
  if (!paths.length || paths.length > 16) fail("Provide 1–16 reviewed artifacts.");
  const items: Snapshot[] = [];
  let total = 0;
  for (const path of paths) {
    const item = await snapshot(path, target);
    total += item.bytes.length;
    if (total > 256 * 1024 * 1024) fail("Review at most 256 MiB per release batch.");
    const m = item.manifest,
      first = items[0]?.manifest;
    if (m.issues.length)
      fail("Resolve artifact blockers in " + m.filename + ": " + m.issues.join("; ").slice(0, 600) + ".");
    if (
      first &&
      (m.ecosystem === "npm" ||
        m.ecosystem !== first.ecosystem ||
        normalize(first.name) !== normalize(m.name) ||
        first.version !== m.version ||
        items.some((x) => x.manifest.filename === m.filename))
    )
      fail("Use distinct files for one package version.");
    items.push(item);
  }
  return items;
}
export function materialize(dir: string, items: Snapshot[]) {
  return items.map(({ manifest, bytes }) => {
    const path = join(dir, manifest.filename);
    writeFileSync(path, bytes, { flag: "wx", mode: 0o600 });
    return path;
  });
}
