import { createHash } from "node:crypto";
import { readFile, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, extname, join, relative, sep } from "node:path";
import { z } from "zod";
import { analyzeExtension, DISTRIBUTION_TARGETS, type ExtensionReport } from "../chrome/analyze";
import { buildCrx3, isCrx, parseCrx } from "../chrome/crx";
import {
  extensionIdFromPublicKeyDer,
  generateExtensionKey,
  manifestKeyFromDer,
  publicKeyDerFromManifestKey,
  publicKeyDerFromPem,
} from "../chrome/extension-id";
import {
  type ExtensionSource,
  extensionSourceFromArchive,
  loadExtensionSource,
  parseManifest,
} from "../chrome/source";
import { writeZip, type ZipInput } from "../chrome/zip";
import { cmdStep, type PlanStep } from "../core/confirm";
import { ok, output } from "../core/exec";
import { requireMacOS } from "../core/platform";
import { ToolError } from "../core/result";
import { formatMatches, matchKnownErrors } from "../knowledge/error-catalog";
import { type Finding, formatFindings, isDirectory, pathExists, resolveUserPath } from "./shared";
import { defineTool, type ToolContext, withConfirmation } from "./types";

/** The one-paragraph answer to "would signing make installing easier?", repeated wherever it matters. */
export const CRX_INSTALLABILITY =
  "A CRX you sign yourself does not install in Chrome on macOS or Windows: Google's documentation says installs there must come from the Chrome Web Store (a file you open or drag in fails with CRX_REQUIRED_PROOF_MISSING). A self-signed CRX is for Linux, where Chrome installs self-hosted extensions, and for enterprise policy on managed machines.";

const kb = (bytes: number) => (bytes < 10240 ? `${bytes} bytes` : `${Math.round(bytes / 1024)} KB`);

function describe(report: ExtensionReport, path: string): string {
  const lines = [
    `${report.name ?? "(no name)"} ${report.version ?? "(no version)"}${report.manifestVersion ? ` — Manifest V${report.manifestVersion}` : ""} — ${report.kind}, ${report.fileCount} files, ${kb(report.totalBytes)}`,
    path,
    report.extensionId
      ? `Extension ID: ${report.extensionId} (from the ${report.extensionIdSource})`
      : "Extension ID: not pinned (no key in manifest.json)",
  ];
  if (report.permissions.length) lines.push(`Permissions: ${report.permissions.join(", ")}`);
  if (report.optionalPermissions.length)
    lines.push(`Optional permissions: ${report.optionalPermissions.join(", ")}`);
  if (report.hostPermissions.length) lines.push(`Host permissions: ${report.hostPermissions.join(", ")}`);
  if (report.optionalHostPermissions.length)
    lines.push(`Optional host permissions: ${report.optionalHostPermissions.join(", ")}`);
  if (report.contentScriptMatches.length)
    lines.push(`Content scripts run on: ${report.contentScriptMatches.join(", ")}`);
  if (report.crx)
    lines.push(
      `CRX${report.crx.version}: ${report.crx.proofs.length} signature(s), ${report.crx.hasWebStoreProof ? "published by the Chrome Web Store" : "self-signed"}`,
    );
  if (report.findings.length) lines.push("", formatFindings(report.findings));
  return lines.join("\n");
}

const hasErrors = (findings: Finding[]) => findings.some((f) => f.severity === "error");

// ------------------------------------------------------------------ inspect

export const chromeExtensionInspectTool = defineTool({
  name: "chrome_extension_inspect",
  title: "Inspect a Chrome extension folder, .zip or .crx",
  description: `action=inspect: read an extension directory, upload .zip or .crx and report its name, version, manifest version, permissions and host permissions, whether manifest.json has a \`key\` and the extension ID that follows from it (or from a CRX's signature), plus what will get in the way of distributing it: Manifest V2, broad host access and \`debugger\` (closer Web Store review), remotely hosted code, missing icons or files the manifest names, a manifest that is not at the zip root, dotfiles and source maps, and — with target=web-store — a \`key\` or \`update_url\` left in the package. For a .crx it verifies every signature and says whether the Chrome Web Store signed it. action=id: only derive the extension ID, from a folder / manifest.json / .zip / .crx / .pem (path) or from a pasted manifest key (manifest_key); a .pem may be the private key Chrome's packer wrote, and only its public half is returned. Reads files and changes nothing. ${CRX_INSTALLABILITY} On a Mac the ways to install are: load the folder unpacked (chrome_extension_install) or publish on the Web Store, where Private and Unlisted items go through the same review as Public ones (chrome_web_store).`,
  input: {
    action: z.enum(["inspect", "id"]),
    path: z
      .string()
      .optional()
      .describe(
        "Extension folder (the one holding manifest.json), .zip or .crx. action=id also takes a manifest.json or a .pem.",
      ),
    manifest_key: z
      .string()
      .optional()
      .describe(
        "action=id: the value of manifest.json's `key` (a base64 public key; not a secret), instead of path.",
      ),
    target: z
      .enum(DISTRIBUTION_TARGETS)
      .optional()
      .describe(
        "inspect: where the package is headed, which decides what counts as a problem. web-store (an upload zip), unpacked (Load unpacked on this machine) or self-hosted (a CRX served from your own server, Linux and managed machines only).",
      ),
  },
  async handler(args, ctx) {
    if (args.action === "id") {
      const res = await deriveId(ctx, args.path, args.manifest_key);
      return {
        summary: `Extension ID: ${res.extensionId} (from ${res.source}).${res.note ? `\n${res.note}` : ""}`,
        data: { extension_id: res.extensionId, manifest_key: res.manifestKey, source: res.source },
        next_steps: [
          `Put "key": "<manifest_key>" in manifest.json to give an unpacked install this ID on every machine.`,
        ],
      };
    }
    if (!args.path) throw new ToolError("path is required for action=inspect.");
    const path = await resolveUserPath(ctx, args.path);
    const src = await loadExtensionSource(path);
    const report = await analyzeExtension(src, args.target);
    const p = JSON.stringify(args.path);
    return {
      summary: describe(report, path),
      structuredOnly: true,
      data: { path, target: args.target, ...report },
      next_steps: hasErrors(report.findings)
        ? ["Fix the ✗ items, then inspect again."]
        : src.kind === "directory"
          ? [
              `chrome_extension_install path=${p} (load it unpacked in Chrome on this Mac)`,
              `chrome_extension_package action=zip path=${p} (build the Chrome Web Store upload)`,
            ]
          : src.kind === "zip"
            ? [`chrome_web_store action=upload path=${p}`]
            : [],
    };
  },
});

async function deriveId(
  ctx: ToolContext,
  pathArg: string | undefined,
  manifestKey: string | undefined,
): Promise<{ extensionId: string; manifestKey: string; source: string; note?: string }> {
  const fromDer = (der: Uint8Array, source: string, note?: string) => ({
    extensionId: extensionIdFromPublicKeyDer(der),
    manifestKey: manifestKeyFromDer(der),
    source,
    note,
  });
  if (manifestKey) return fromDer(publicKeyDerFromManifestKey(manifestKey), "the manifest key");
  if (!pathArg) throw new ToolError("action=id needs path or manifest_key.");
  const path = await resolveUserPath(ctx, pathArg);
  if (!(await isDirectory(path))) {
    const buf = await readFile(path);
    if (isCrx(buf)) {
      const crx = parseCrx(buf);
      const own = crx.proofs.find((p) => p.isExtensionKey);
      if (!own) throw new ToolError("Chrome extension package: the CRX carries no proof from its own key.");
      return fromDer(
        own.publicKeyDer,
        "the CRX signature",
        crx.hasWebStoreProof
          ? "Published by the Chrome Web Store."
          : "Self-signed: not installable in Chrome on macOS or Windows.",
      );
    }
    const text = buf.subarray(0, 64).toString("latin1");
    if (text.includes("-----BEGIN")) return fromDer(publicKeyDerFromPem(buf.toString("utf8")), "the PEM key");
    if (basename(path).toLowerCase().endsWith(".json")) {
      const { manifest } = parseManifestFile(buf.toString("utf8"));
      return fromDer(publicKeyDerFromManifestKey(requireKey(manifest)), "the manifest key");
    }
  }
  const src = await loadExtensionSource(path);
  if (!src.manifest) throw new ToolError(`${src.manifestProblem ?? "No manifest.json"} in ${path}.`);
  return fromDer(publicKeyDerFromManifestKey(requireKey(src.manifest)), "the manifest key");
}

function parseManifestFile(text: string) {
  try {
    return parseManifest(text);
  } catch (e) {
    throw new ToolError(`Manifest is not valid JSON. ${(e as Error).message}`);
  }
}

function requireKey(manifest: Record<string, unknown>): string {
  if (typeof manifest.key !== "string" || !manifest.key)
    throw new ToolError("Chrome extension key: manifest.json has no key, so nothing fixes its ID.", {
      hint: "Chrome then assigns an unpacked install an ID of its own. To choose one: chrome_extension_package action=generate_key, and add the returned key to manifest.json. For a published item, chrome_web_store action=status returns the store's key.",
    });
  return manifest.key;
}

// ------------------------------------------------------------------ package

/** What goes into a package built from a folder, and what was left out and why. */
export async function collectPackageFiles(
  src: ExtensionSource,
  opts: {
    includeSourceMaps: boolean;
    stripKey: boolean;
    exclude: string[];
    outputPath?: string;
    keyIdentity?: string;
  },
): Promise<{ inputs: ZipInput[]; excluded: { file: string; why: string }[]; keyStripped: boolean }> {
  const inputs: ZipInput[] = [];
  const excluded: { file: string; why: string }[] = [];
  const outRel =
    opts.outputPath && !relative(src.path, opts.outputPath).startsWith("..")
      ? relative(src.path, opts.outputPath).split(sep).join("/")
      : undefined;
  const userExcludes = opts.exclude.map((e) => e.replace(/^\.?\/+/, "").replace(/\/+$/, ""));
  let keyStripped = false;
  for (const f of src.files) {
    const segments = f.name.split("/");
    const why =
      opts.keyIdentity && f.identity === opts.keyIdentity
        ? "signing key"
        : segments.some((s) => s.startsWith("."))
          ? "dotfile"
          : segments[0] === "_metadata" || segments[0] === "__MACOSX"
            ? "reserved name"
            : f.name === outRel
              ? "the output file itself"
              : /\.pem$/i.test(f.name)
                ? "a .pem key must never ship inside the package"
                : !opts.includeSourceMaps && f.name.endsWith(".map")
                  ? "source map"
                  : userExcludes.some((e) => f.name === e || f.name.startsWith(`${e}/`))
                    ? "exclude"
                    : undefined;
    if (why) {
      excluded.push({ file: f.name, why });
      continue;
    }
    let data: Uint8Array = await f.read(Number.MAX_SAFE_INTEGER);
    if (f.name === "manifest.json" && opts.stripKey && src.manifest && "key" in src.manifest) {
      const { key: _key, ...rest } = src.manifest;
      data = Buffer.from(`${JSON.stringify(rest, null, 2)}\n`);
      keyStripped = true;
    }
    inputs.push({ name: f.name, data });
  }
  return { inputs, excluded, keyStripped };
}

function packageBaseName(src: ExtensionSource): string {
  const m = src.manifest ?? {};
  const name = typeof m.name === "string" && !m.name.startsWith("__MSG_") ? m.name : "";
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const folder = basename(src.path, extname(src.path));
  const version = typeof m.version === "string" ? `-${m.version.replace(/[^0-9.]/g, "")}` : "";
  return `${slug || folder}${version}`;
}

const sha256 = (buf: Uint8Array) => createHash("sha256").update(buf).digest("hex");

export const chromeExtensionPackageTool = defineTool({
  name: "chrome_extension_package",
  title: "Build a Chrome Web Store zip or a CRX3, or generate an extension key",
  description: `action=zip: build the Chrome Web Store upload from an extension folder: a plain zip with manifest.json at the root, without dotfiles, .pem keys, _metadata or __MACOSX, optionally without source maps (include_source_maps=false) or extra paths (exclude). It inspects the result as a Web Store upload and flags a \`key\` or \`update_url\`; strip_key=true writes the zip's manifest without \`key\` and leaves the source alone. Creating or replacing a zip requires confirmation. Symlinks must stay inside the extension folder. action=crx (confirm): sign a folder or zip as a CRX3 with an RSA private key (key_path, the .pem). The format is written here in Node rather than by launching Chrome, and the result is read back and its signature verified. ${CRX_INSTALLABILITY} action=generate_key (confirm): create a new RSA-2048 private key at output_path (mode 0600, never overwrites a file) and return the \`key\` string for manifest.json and the extension ID it fixes; the private key itself is never returned. Keep the .pem outside the extension folder and out of version control: whoever holds it can sign updates as this extension.`,
  mutating: true,
  input: {
    action: z.enum(["zip", "crx", "generate_key"]),
    path: z
      .string()
      .optional()
      .describe(
        "zip: the extension folder (the one holding manifest.json). crx: that folder, or a .zip built from it.",
      ),
    output_path: z
      .string()
      .optional()
      .describe(
        "Where to write. zip/crx default: <name>-<version>.zip|.crx next to the folder. generate_key: required, the .pem to create.",
      ),
    key_path: z
      .string()
      .optional()
      .describe("crx: path of the RSA private key (.pem). Only the path is passed, never the key."),
    include_source_maps: z
      .boolean()
      .optional()
      .describe("zip/crx from a folder: keep *.map files (default true)."),
    strip_key: z
      .boolean()
      .optional()
      .describe(
        "zip/crx from a folder: write manifest.json without its `key` field (default false; the source file is not touched).",
      ),
    exclude: z
      .array(z.string())
      .optional()
      .describe(
        "zip/crx from a folder: more files or folders to leave out, relative to the extension folder.",
      ),
  },
  async handler(args, ctx, extra) {
    if (args.action === "generate_key") {
      if (!args.output_path) throw new ToolError("output_path is required: the .pem file to create.");
      const out = await resolveUserPath(ctx, args.output_path, false);
      if (await pathExists(out))
        throw new ToolError(`Chrome extension key: ${out} already exists and will not be overwritten.`, {
          hint: "A different key means a different extension ID. To read the ID of the existing key: chrome_extension_inspect action=id path=<that file>.",
        });
      if (!(await isDirectory(dirname(out))))
        throw new ToolError(`The folder ${dirname(out)} does not exist.`);
      return withConfirmation(
        ctx,
        extra,
        args,
        () => ({
          title: `Generate a Chrome extension signing key at ${out}`,
          steps: [
            { description: `Create an RSA-2048 private key and write it to ${out} (PKCS#8 PEM, mode 0600)` },
            { description: "Return the public `key` string for manifest.json and the extension ID it fixes" },
          ],
          warnings: [
            "Keep this file outside the extension folder and out of version control, and back it up: a self-signed CRX or a pinned unpacked ID cannot be reproduced without it.",
          ],
        }),
        async () => {
          const { privateKeyPem, publicKeyDer } = generateExtensionKey();
          await writeFile(out, privateKeyPem, { mode: 0o600, flag: "wx" });
          const id = extensionIdFromPublicKeyDer(publicKeyDer);
          return {
            summary: `Wrote a new private key to ${out}.\nExtension ID: ${id}\nAdd the returned manifest_key to manifest.json as "key" to give unpacked installs this ID.`,
            data: { private_key_path: out, manifest_key: manifestKeyFromDer(publicKeyDer), extension_id: id },
            next_steps: [
              'Add "key": "<manifest_key>" to manifest.json',
              "chrome_extension_inspect action=id path=<extension folder> to confirm the ID",
            ],
          };
        },
      );
    }

    if (!args.path) throw new ToolError(`path is required for action=${args.action}.`);
    const path = await resolveUserPath(ctx, args.path);
    const src = await loadExtensionSource(path);
    if (src.kind === "crx")
      throw new ToolError("path is already a .crx. Give the extension folder or its zip.");
    if (args.action === "zip" && src.kind !== "directory")
      throw new ToolError("action=zip packages an extension folder; path is a file.");
    if (!src.manifest) {
      const problem = (await analyzeExtension(src)).findings[0];
      throw new ToolError(problem?.message ?? "No manifest.json.", { hint: problem?.fix });
    }

    const ext = args.action === "zip" ? ".zip" : ".crx";
    const out = args.output_path
      ? await resolveUserPath(ctx, args.output_path, false)
      : join(dirname(path), `${packageBaseName(src)}${ext}`);
    if (out === path) throw new ToolError("output_path is the input file.");
    const exists = await pathExists(out);
    const fromFolder = src.kind === "directory";
    if (args.action === "crx" && !args.key_path)
      throw new ToolError("key_path is required for action=crx: the RSA private key (.pem).", {
        hint: "Use the .pem written when the extension was first packed, or chrome_extension_package action=generate_key.",
      });
    const keyPath = args.action === "crx" ? await resolveUserPath(ctx, args.key_path!) : undefined;
    const identity = async (file: string) => {
      const info = await stat(file);
      return `${info.dev}:${info.ino}`;
    };
    const keyIdentity = keyPath && (await identity(keyPath));
    const outputIdentity = exists ? await identity(out) : undefined;
    if (keyIdentity && keyIdentity === outputIdentity)
      throw new ToolError("Chrome extension key: output_path would overwrite the signing key.");
    // Build the archive once per call: a preview reports exactly what the confirmed call will write.
    const built = fromFolder
      ? await collectPackageFiles(src, {
          includeSourceMaps: args.include_source_maps ?? true,
          stripKey: !!args.strip_key,
          exclude: args.exclude ?? [],
          outputPath: out,
          keyIdentity,
        })
      : undefined;
    if (built && !built.inputs.some((i) => i.name === "manifest.json"))
      throw new ToolError("manifest.json was excluded, so there is nothing to package.");
    const zip = built ? writeZip(built.inputs) : await readFile(path);
    // Judge what ships, not the folder it came from: excluded files and a stripped key are gone.
    const report = await analyzeExtension(
      built ? await extensionSourceFromArchive(path, zip) : src,
      args.action === "zip" ? "web-store" : "self-hosted",
    );
    const findings = report.findings;
    const pemInside = built?.excluded.filter((e) => /\.pem$/i.test(e.file)).map((e) => e.file) ?? [];
    const warnings = [
      ...(exists ? [`${out} already exists and will be replaced.`] : []),
      ...(pemInside.length
        ? [
            `Left out ${pemInside.join(", ")}: a .pem inside the extension folder is one copy away from being published. Move it out.`,
          ]
        : []),
    ];
    const details = {
      version: report.version,
      file_count: built?.inputs.length ?? report.fileCount,
      excluded: built?.excluded.slice(0, 100) ?? [],
      key_stripped: built?.keyStripped ?? false,
      findings,
    };

    if (args.action === "zip") {
      const execute = async () => {
        if (exists) await rm(out, { force: true });
        await writeFile(out, zip, { flag: "wx" });
        return {
          summary: `Created ${out} (${kb(zip.length)}, ${details.file_count} files${details.excluded.length ? `, ${details.excluded.length} left out` : ""}${details.key_stripped ? ", key removed from its manifest" : ""}).${findings.length ? `\n${formatFindings(findings)}` : ""}`,
          data: { output: out, bytes: zip.length, sha256: sha256(zip), ...details },
          next_steps: hasErrors(findings)
            ? ["Fix the ✗ items and package again before uploading."]
            : [`chrome_web_store action=upload path=${JSON.stringify(out)}`],
        };
      };
      return withConfirmation(
        ctx,
        extra,
        { ...args, out, outputIdentity },
        () => ({
          title: `Package ${basename(path)} → ${out}`,
          steps: [{ description: `Write a ${kb(zip.length)} zip of ${details.file_count} files` }],
          warnings,
        }),
        execute,
      );
    }

    // crx
    if (!keyPath) throw new ToolError("key_path is required for action=crx.");
    const steps: PlanStep[] = [
      ...(fromFolder ? [{ description: `Zip ${details.file_count} files from ${path}` }] : []),
      {
        description: `Sign it as a CRX3 with the RSA key at ${keyPath} (the key is read, never copied or printed)`,
      },
      { description: `Write ${out}, read it back and verify the signature` },
    ];
    return withConfirmation(
      ctx,
      extra,
      { ...args, out, outputIdentity, keyIdentity },
      () => ({
        title: `Sign ${basename(path)} as ${basename(out)}`,
        steps,
        warnings,
        notes: [CRX_INSTALLABILITY],
      }),
      async () => {
        const { crx, extensionId } = buildCrx3(zip, await readFile(keyPath, "utf8"));
        if (exists) await rm(out, { force: true });
        await writeFile(out, crx, { flag: "wx" });
        const check = parseCrx(await readFile(out));
        if (!check.proofs.some((p) => p.isExtensionKey && p.signatureValid))
          throw new ToolError(`Chrome extension package: ${out} did not verify after writing.`);
        return {
          summary: `Created ${out} (${kb(crx.length)}), signed as extension ${extensionId}.\n${CRX_INSTALLABILITY}`,
          data: {
            output: out,
            bytes: crx.length,
            sha256: sha256(crx),
            extension_id: extensionId,
            ...details,
          },
          next_steps: [
            "Linux: serve it over HTTPS with an update manifest and set update_url (developer.chrome.com/docs/extensions/how-to/distribute/host-on-linux)",
            "macOS: chrome_extension_install path=<folder> instead, or publish with chrome_web_store",
          ],
        };
      },
    );
  },
});

// ------------------------------------------------------------------ guided unpacked install

/** Chromium-family browsers on macOS: the AppleScript application name and where the profile lives. */
export const CHROME_BROWSERS = {
  chrome: { app: "Google Chrome", bundleId: "com.google.Chrome", dataDir: "Google/Chrome" },
  "chrome-beta": {
    app: "Google Chrome Beta",
    bundleId: "com.google.Chrome.beta",
    dataDir: "Google/Chrome Beta",
  },
  "chrome-canary": {
    app: "Google Chrome Canary",
    bundleId: "com.google.Chrome.canary",
    dataDir: "Google/Chrome Canary",
  },
  chromium: { app: "Chromium", bundleId: "org.chromium.Chromium", dataDir: "Chromium" },
  brave: { app: "Brave Browser", bundleId: "com.brave.Browser", dataDir: "BraveSoftware/Brave-Browser" },
  edge: { app: "Microsoft Edge", bundleId: "com.microsoft.edgemac", dataDir: "Microsoft Edge" },
} as const;
export type ChromeBrowserId = keyof typeof CHROME_BROWSERS;
const BROWSER_IDS = Object.keys(CHROME_BROWSERS) as [ChromeBrowserId, ...ChromeBrowserId[]];

export type DeveloperMode = "on" | "off" | "unknown";

export function preferencesPath(homeDir: string, browser: ChromeBrowserId, profileDirectory: string): string {
  return join(
    homeDir,
    "Library",
    "Application Support",
    CHROME_BROWSERS[browser].dataDir,
    profileDirectory,
    "Preferences",
  );
}

/**
 * One boolean from the browser's Preferences file (extensions.ui.developer_mode), to skip a step that
 * is already done. Nothing else in the profile is looked at or returned. Chrome writes this file a
 * little after the toggle changes, so "off" can lag a switch flipped seconds ago.
 */
export async function readDeveloperMode(path: string): Promise<DeveloperMode> {
  try {
    const prefs = JSON.parse(await readFile(path, "utf8"));
    const value = prefs?.extensions?.ui?.developer_mode;
    return value === true ? "on" : value === false || value === undefined ? "off" : "unknown";
  } catch {
    return "unknown";
  }
}

/** AppleScript that puts the extensions page in front. The application name comes from the table above. */
export function openExtensionsPageArgs(app: string): string[] {
  return [
    "-e",
    `tell application "${app}"`,
    "-e",
    "activate",
    "-e",
    "if (count of windows) = 0 then make new window",
    "-e",
    'tell front window to make new tab with properties {URL:"chrome://extensions"}',
    "-e",
    "end tell",
  ];
}

/**
 * SEAM: the native drag-source panel.
 *
 * Chrome only loads an unpacked extension by hand. A small native panel that floats over the browser
 * window and offers the folder as something to drag (or to pick in "Load unpacked") makes that one
 * gesture; one is being prototyped outside this repository. Until it has a settled command line,
 * this function is the single place that decides how such a helper is started: `helper_path` names
 * the executable, and these are the arguments it receives. Adopting the panel means changing this
 * function (and, once it ships with the package, defaulting `helper_path`); nothing else in the
 * install flow depends on it.
 */
export function dragSourceHelperArgs(req: {
  folder: string;
  name: string;
  browser: ChromeBrowserId;
  developerMode: DeveloperMode;
  preferencesPath: string;
}): string[] {
  return [
    "--folder",
    req.folder,
    "--name",
    req.name,
    "--browser-bundle-id",
    CHROME_BROWSERS[req.browser].bundleId,
    "--dev-mode",
    req.developerMode,
    "--prefs",
    req.preferencesPath,
  ];
}

export function unpackedInstallSteps(req: {
  app: string;
  folder: string;
  developerMode: DeveloperMode;
  pageOpened: boolean;
  clipboard: boolean;
  expectedId?: string;
}): string[] {
  const steps: string[] = [];
  if (!req.pageOpened) steps.push(`In ${req.app}, open chrome://extensions (type it in the address bar).`);
  if (req.developerMode !== "on")
    steps.push(
      `Turn on "Developer mode" (the switch at the top right of the page)${req.developerMode === "unknown" ? " if it is not already on" : ""}.`,
    );
  steps.push(
    `Click "Load unpacked". In the file dialog press Cmd+Shift+G, ${req.clipboard ? "paste (the folder path is on the clipboard)" : `type ${req.folder}`}, press Return, then click Select.`,
    `The extension's card appears${req.expectedId ? ` with ID ${req.expectedId}` : ""}. If Chrome shows an error instead, its text is explained in notarize://catalog/errors; chrome_extension_inspect action=inspect target=unpacked rechecks the folder.`,
  );
  return steps;
}

export const chromeExtensionInstallTool = defineTool({
  name: "chrome_extension_install",
  title: "Guide loading an unpacked extension into Chrome on this Mac",
  description: `Chrome only loads an unpacked extension by hand: chrome://extensions → turn on Developer mode → Load unpacked → choose the folder. Nothing can do that for the user (the \`--load-extension\` flag was removed from Google Chrome 137 and later; it still works in Chromium and Chrome for Testing), so this tool makes it short. After confirmation it checks the folder (manifest.json at its root), copies the folder's path to the clipboard (pbcopy), opens chrome://extensions in the chosen browser in a new tab (osascript), reads one boolean from the browser's Preferences file to say whether Developer mode is already on, and returns the exact remaining steps and the extension ID to expect when manifest.json has a \`key\`. It clicks nothing in the browser and reads nothing else from the profile. macOS asks once to let the calling app control the browser (Automation); if that is refused the result says so and gives the steps by hand. Dragging the folder onto the extensions page is widely reported to work too, but Google's documentation only describes Load unpacked. helper_path (experimental) starts a native drag-source panel alongside; no such helper ships with this package yet. An unpacked extension stays installed across restarts; after rebuilding the folder, press the reload arrow on its card.`,
  mutating: true,
  input: {
    path: z
      .string()
      .describe(
        "The extension folder: the one that directly contains manifest.json (for a bundler, its output folder).",
      ),
    browser: z
      .enum(BROWSER_IDS)
      .optional()
      .describe(
        "Which Chromium-family browser to open (default chrome). All take the same steps; only Google Chrome was checked against Google's documentation.",
      ),
    profile_directory: z
      .string()
      .optional()
      .describe(
        'Profile folder whose Developer mode setting to read (default "Default"; others are "Profile 1", …). It does not choose the window the tab opens in.',
      ),
    helper_path: z
      .string()
      .optional()
      .describe(
        "Experimental: an executable that shows a native panel with the folder as a drag source. It is started with --folder, --name, --browser-bundle-id, --dev-mode and --prefs.",
      ),
  },
  async handler(args, ctx, extra) {
    requireMacOS(ctx.platform, "The guided unpacked install");
    const folder = await resolveUserPath(ctx, args.path);
    if (!(await isDirectory(folder)))
      throw new ToolError(`Load unpacked takes a folder, and ${folder} is a file.`, {
        hint: "Unzip it first, or point at the build output folder. A .crx cannot be installed this way on macOS.",
      });
    const src = await loadExtensionSource(folder);
    const report = await analyzeExtension(src, "unpacked");
    if (!src.manifest || hasErrors(report.findings)) {
      const text = formatFindings(report.findings.filter((f) => f.severity === "error"));
      const known = matchKnownErrors(text, ["chrome-extension"]);
      throw new ToolError(`Chrome would refuse to load ${folder}:\n${text}`, {
        hint: known.length ? formatMatches(known) : undefined,
        data: { findings: report.findings },
        next_steps: [
          `chrome_extension_inspect action=inspect path=${JSON.stringify(args.path)} target=unpacked`,
        ],
      });
    }
    const browser = args.browser ?? "chrome";
    const { app } = CHROME_BROWSERS[browser];
    const prefs = preferencesPath(ctx.platform.homeDir, browser, args.profile_directory ?? "Default");
    const helper = args.helper_path ? await resolveUserPath(ctx, args.helper_path) : undefined;
    const openArgs = openExtensionsPageArgs(app);
    const name = report.name ?? basename(folder);

    return withConfirmation(
      ctx,
      extra,
      args,
      async () => {
        const developerMode = await readDeveloperMode(prefs);
        return {
          destructive: !!helper,
          title: `Open ${app} on chrome://extensions to load ${name} unpacked`,
          steps: [
            { description: `Copy ${folder} to the clipboard (replaces what is there)`, command: "pbcopy" },
            cmdStep(`Bring ${app} forward and open chrome://extensions in a new tab`, "osascript", openArgs),
            ...(helper
              ? [
                  cmdStep(
                    "Start the drag-source panel (runs the supplied executable with the server environment)",
                    helper,
                    dragSourceHelperArgs({ folder, name, browser, developerMode, preferencesPath: prefs }),
                  ),
                ]
              : []),
          ],
          warnings: report.findings.filter((f) => f.severity === "warning").map((f) => f.message),
          notes: [
            `Developer mode is ${developerMode === "unknown" ? "unknown (could not read the browser's Preferences)" : developerMode}.`,
            "Then, by hand:",
            ...unpackedInstallSteps({
              app,
              folder,
              developerMode,
              pageOpened: true,
              clipboard: true,
              expectedId: report.extensionId,
            }).map((s, i) => `  ${i + 1}. ${s}`),
          ],
        };
      },
      async () => {
        const developerMode = await readDeveloperMode(prefs);
        const copy = await ctx.runner.run("pbcopy", [], { stdin: folder, timeoutMs: 10000 });
        const open = await ctx.runner.run("osascript", openArgs, { timeoutMs: 60000 });
        const problems: string[] = [];
        if (!ok(copy))
          problems.push(`Could not copy the path to the clipboard: ${output(copy) || "pbcopy failed"}`);
        if (!ok(open)) {
          const text = output(open);
          const known = matchKnownErrors(text, ["chrome-extension"]);
          problems.push(
            `Could not open the extensions page in ${app}: ${text.slice(0, 400) || "osascript failed"}${known.length ? `\n${formatMatches(known)}` : ""}`,
          );
        }
        let helperState: "started" | "failed" | undefined;
        if (helper) {
          const proc = ctx.runner.start(
            helper,
            dragSourceHelperArgs({ folder, name, browser, developerMode, preferencesPath: prefs }),
            { timeoutMs: 15 * 60 * 1000, retainOutput: false },
          );
          // The panel stays up until the user is done; only a start that fails at once is reported.
          const early = await Promise.race([
            proc.result,
            new Promise<undefined>((r) => setTimeout(() => r(undefined), 1500)),
          ]);
          helperState = early && !ok(early) ? "failed" : "started";
          if (helperState === "failed")
            problems.push(
              `The drag-source helper did not start: ${output(early!).slice(0, 300) || early!.spawnError}`,
            );
        }
        const steps = unpackedInstallSteps({
          app,
          folder,
          developerMode,
          pageOpened: ok(open),
          clipboard: ok(copy),
          expectedId: report.extensionId,
        });
        return {
          summary: [
            ok(open)
              ? `${app} is on chrome://extensions${ok(copy) ? ", and the folder path is on the clipboard" : ""}.`
              : `${app} was not opened.`,
            `Developer mode: ${developerMode === "on" ? "already on" : developerMode === "off" ? "off (per the saved preferences)" : "unknown"}.`,
            ...problems,
            "",
            "Remaining steps for the user:",
            ...steps.map((s, i) => `${i + 1}. ${s}`),
          ].join("\n"),
          data: {
            folder,
            browser: app,
            developer_mode: developerMode,
            page_opened: ok(open),
            clipboard: ok(copy),
            helper: helperState,
            extension_id: report.extensionId,
            remaining_steps: steps,
            findings: report.findings,
          },
          next_steps: [
            "Give the user the remaining steps; nothing can click Load unpacked for them.",
            ...(report.extensionId
              ? []
              : [
                  "To keep the same ID on every machine: chrome_extension_package action=generate_key, then add the key to manifest.json",
                ]),
          ],
          isError: !ok(open) && !ok(copy),
        };
      },
    );
  },
});
