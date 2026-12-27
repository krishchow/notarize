import { readdir, readFile, realpath, stat } from "node:fs/promises";
import { extname, isAbsolute, join, relative, sep } from "node:path";
import { ToolError } from "../core/result";
import { type CrxInfo, isCrx, parseCrx } from "./crx";
import { readZip } from "./zip";

/** An extension as a directory, a .zip or a .crx, read the same way. */
export interface ExtensionFile {
  /** Forward-slash path relative to the extension root. */
  name: string;
  size: number;
  /** Filesystem identity for excluding the signing key, including aliases. */
  identity?: string;
  read(maxBytes?: number): Promise<Buffer>;
}

export interface ExtensionSource {
  kind: "directory" | "zip" | "crx";
  path: string;
  files: ExtensionFile[];
  /** Parsed manifest.json, when it is at the root and parses. */
  manifest?: Record<string, unknown>;
  /** Why there is no manifest, in Chrome's own terms where it has one. */
  manifestProblem?: string;
  /** manifest.json has // or block comments, which Chrome accepts and strict JSON tools reject. */
  manifestHasComments?: boolean;
  /** Where manifest.json was found when it is not at the root (a zip that wraps a folder). */
  nestedManifest?: string;
  crx?: CrxInfo;
}

const MAX_FILES = 20000;
const MAX_DEPTH = 32;

async function walk(root: string, rel = "", out: ExtensionFile[] = [], depth = 0): Promise<ExtensionFile[]> {
  for (const entry of await readdir(join(root, rel), { withFileTypes: true })) {
    const name = rel ? `${rel}/${entry.name}` : entry.name;
    let abs = join(root, name);
    if (entry.isSymbolicLink()) {
      abs = await realpath(abs);
      const target = relative(root, abs);
      if (isAbsolute(target) || target === ".." || target.startsWith(`..${sep}`))
        throw new ToolError(`Chrome extension package: ${name} links outside the extension folder.`);
    }
    // Chrome reads through symlinks, so a linked file or folder is part of the extension.
    const info = await stat(abs).catch(() => undefined);
    if (!info) continue;
    if (info.isDirectory()) {
      if (depth < MAX_DEPTH) await walk(root, name, out, depth + 1);
    } else if (info.isFile()) {
      out.push({ name, size: info.size, identity: `${info.dev}:${info.ino}`, read: () => readFile(abs) });
    }
    if (out.length > MAX_FILES)
      throw new ToolError(`Chrome extension package: more than ${MAX_FILES} files under ${root}.`, {
        hint: "Point at the built extension folder (the one holding manifest.json), not the project root with node_modules.",
      });
  }
  return out;
}

/** Remove // and block comments outside strings. Chrome's manifest parser allows them. */
export function stripJsonComments(text: string): string {
  let out = "";
  let i = 0;
  let inString = false;
  while (i < text.length) {
    const c = text[i];
    if (inString) {
      out += c;
      if (c === "\\") out += text[++i] ?? "";
      else if (c === '"') inString = false;
      i++;
    } else if (c === '"') {
      inString = true;
      out += c;
      i++;
    } else if (c === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
    } else if (c === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      i = end < 0 ? text.length : end + 2;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

export function parseManifest(raw: string): { manifest: Record<string, unknown>; hasComments: boolean } {
  const text = raw.replace(/^\uFEFF/, "");
  const attempt = (t: string) => {
    const value: unknown = JSON.parse(t);
    if (!value || typeof value !== "object" || Array.isArray(value))
      throw new Error("the top level is not an object");
    return value as Record<string, unknown>;
  };
  try {
    return { manifest: attempt(text), hasComments: false };
  } catch (first) {
    try {
      return { manifest: attempt(stripJsonComments(text)), hasComments: true };
    } catch {
      throw first;
    }
  }
}

/** Read an archive that is already in memory (a .zip or .crx, or a zip that was just built). */
export async function extensionSourceFromArchive(path: string, buf: Buffer): Promise<ExtensionSource> {
  const crx = isCrx(buf) ? parseCrx(buf) : undefined;
  if (!crx && extname(path).toLowerCase() === ".crx")
    throw new ToolError("Chrome extension package: not a readable CRX file (missing Cr24 magic).", {
      hint: "A .crx starts with the bytes Cr24. This file may be a zip that was renamed.",
    });
  const entries = readZip(crx ? crx.zip : buf).filter((e) => !e.isDirectory);
  return withManifest({
    kind: crx ? "crx" : "zip",
    path,
    crx,
    files: entries.map((e) => ({ name: e.name, size: e.size, read: async (max) => e.data(max) })),
  });
}

export async function loadExtensionSource(path: string): Promise<ExtensionSource> {
  if ((await stat(path)).isDirectory())
    return withManifest({ kind: "directory", path, files: await walk(await realpath(path)) });
  return extensionSourceFromArchive(path, await readFile(path));
}

async function withManifest(source: ExtensionSource): Promise<ExtensionSource> {
  const manifestFile = source.files.find((f) => f.name === "manifest.json");
  if (!manifestFile) {
    source.nestedManifest = source.files
      .map((f) => f.name)
      .filter((n) => n.endsWith("/manifest.json"))
      .sort((a, b) => a.length - b.length)[0];
    source.manifestProblem = "Manifest file is missing or unreadable";
    return source;
  }
  try {
    const parsed = parseManifest((await manifestFile.read(4 * 1024 * 1024)).toString("utf8"));
    source.manifest = parsed.manifest;
    source.manifestHasComments = parsed.hasComments;
  } catch (e) {
    source.manifestProblem = `Manifest is not valid JSON. ${(e as Error).message}`;
  }
  return source;
}
