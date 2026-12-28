import { join } from "node:path";
import { ToolError } from "../core/result";
import type { ToolContext } from "../tools/types";
import { materialize, type Snapshot } from "./artifacts";
import { digest } from "./manifest";
import { fail, type Identity, indexUrl, normalize, type RegistryId, registries } from "./registry";
import { command, isolated, LONG_RUN, temporary } from "./run";

export function install(id: RegistryId, p: Identity) {
  return id === "npm"
    ? "npm install " + p.name + "@" + p.version
    : "python -m pip install " +
        // TestPyPI lets anyone register a name, so never resolve dependencies from it.
        (id === "testpypi" ? "--index-url " + indexUrl(id) + " --no-deps " : "") +
        p.name +
        "==" +
        p.version;
}
/** Where smoke() resolves Python dependencies and build backends for every public destination. */
export const dependencyIndex = indexUrl("pypi");
export async function smoke(
  ctx: ToolContext,
  items: Snapshot[],
  imports: string[],
  signal: AbortSignal,
  offline = false,
) {
  for (const item of items)
    await temporary(async (home) => {
      const [path] = materialize(home, [item]),
        p = item.manifest,
        opts = isolated(home, home, signal, LONG_RUN);
      if (p.ecosystem === "npm") {
        await command(
          ctx,
          "npm",
          [
            "install",
            "--no-audit",
            "--no-fund",
            ...(offline ? ["--offline", "--ignore-scripts"] : ["--registry=" + registries.npm.metadata]),
            path,
          ],
          opts,
        );
        if (p.library || imports.length)
          for (const mod of imports.length ? imports : [p.name])
            await command(
              ctx,
              "node",
              ["--input-type=module", "-e", "await import(process.argv[1])", mod],
              opts,
            );
        for (const bin of p.entries)
          await command(ctx, join(home, "node_modules/.bin", bin), ["--help"], opts);
      } else {
        const venv = join(home, "env"),
          python = join(venv, "bin/python");
        await command(ctx, "python3", ["-m", "venv", venv], opts);
        await command(
          ctx,
          python,
          [
            "-m",
            "pip",
            "install",
            "--disable-pip-version-check",
            // The artifact is this local file. Only its dependencies and an sdist's build backend come
            // from an index, and that is always pypi.org: on TestPyPI anyone can register their names.
            ...(offline ? ["--no-index", "--no-deps"] : ["--index-url", dependencyIndex]),
            path,
          ],
          opts,
        );
        for (const mod of imports.length ? imports : [normalize(p.name).replaceAll("-", "_")])
          await command(
            ctx,
            python,
            ["-I", "-c", "import importlib,sys; importlib.import_module(sys.argv[1])", mod],
            opts,
          );
        for (const bin of p.entries) await command(ctx, join(venv, "bin", bin), ["--help"], opts);
      }
    });
}
/**
 * Fetch with redirects refused. `stores` names file-store origins a provider is known to redirect a
 * download to: exactly one such hop is followed, as a new request without the registry credential.
 */
export async function get(
  ctx: ToolContext,
  url: string,
  max: number,
  bearer?: string,
  stores?: string[],
): Promise<Buffer | null> {
  // An idle timeout, not a total one: a large artifact may take minutes on an ordinary connection.
  const stalled = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const touch = () => {
    clearTimeout(timer);
    timer = setTimeout(() => stalled.abort(), 30000);
  };
  try {
    touch();
    const res = await ctx.fetch(url, {
      redirect: stores ? "manual" : "error",
      ...(bearer ? { headers: { Authorization: "Bearer " + bearer } } : {}),
      signal: stalled.signal,
    });
    if (stores && res.status >= 300 && res.status < 400) {
      await res.body?.cancel();
      clearTimeout(timer);
      const next = new URL(res.headers.get("location") ?? "", url);
      if (next.protocol !== "https:" || !stores.includes(next.origin) || next.username || next.password)
        fail("Untrusted download origin.");
      return await get(ctx, next.href, max);
    }
    if (res.status === 404) return null;
    if (!res.ok || !res.body) throw Error();
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of res.body) {
      touch();
      size += chunk.length;
      if (size > max) fail("Registry response too large.");
      chunks.push(Buffer.from(chunk));
    }
    return Buffer.concat(chunks);
  } catch (e) {
    if (e instanceof ToolError) throw e;
    if (stalled.signal.aborted) fail("Registry download stalled. Retry verify without uploading.");
    fail("Registry unavailable or unsafe redirect. Retry status before publishing.");
  } finally {
    clearTimeout(timer);
  }
}
export async function lookup(ctx: ToolContext, id: RegistryId, name: string, version?: string) {
  const npm = id === "npm";
  const url =
    registries[id].metadata +
    encodeURIComponent(npm ? name : normalize(name)) +
    (version ? "/" + encodeURIComponent(version) : "") +
    (npm ? "" : "/json");
  const body = await get(ctx, url, 16 * 1024 * 1024);
  if (!body) return null;
  try {
    const data = JSON.parse(body.toString());
    const p = npm ? data : data.info;
    if ((npm ? p.name !== name : normalize(p.name) !== normalize(name)) || (version && p.version !== version))
      throw Error();
    return {
      version: npm && !version ? p["dist-tags"]?.latest : p.version,
      files: (npm ? (p.dist ? [{ url: p.dist.tarball, filename: "" }] : []) : data.urls) as {
        url: string;
        filename: string;
        digests?: { sha256?: string };
      }[],
    };
  } catch {
    fail("Unexpected registry metadata. Verify package identity.");
  }
}
export async function reconcile(ctx: ToolContext, id: RegistryId, items: Snapshot[]) {
  const p = items[0].manifest;
  const remote = await lookup(ctx, id, p.name, p.version);
  const missing: string[] = [],
    mismatch: string[] = [],
    matched: string[] = [];
  for (const { manifest: m } of items) {
    const file = remote?.files.find((f) => id === "npm" || f.filename === m.filename);
    if (!file) {
      if (id === "npm" && remote) fail("Version exists without a tarball. Recheck status.");
      missing.push(m.filename);
      continue;
    }
    const url = new URL(file.url);
    if (!registries[id].downloads.includes(url.origin) || url.password || url.username)
      fail("Untrusted download origin.");
    const bytes = await get(ctx, url.href, 128 * 1024 * 1024);
    if (!bytes) fail("Registry propagation pending. Retry verify without uploading.");
    if (digest(bytes) !== m.sha256 || (file.digests?.sha256 && file.digests.sha256 !== m.sha256))
      mismatch.push(m.filename);
    else matched.push(m.filename);
  }
  const status = mismatch.length
    ? "mismatch"
    : missing.length
      ? remote
        ? "partial"
        : "not_found"
      : "published";
  return { status, missing, mismatch, matched, install: install(id, p) };
}
