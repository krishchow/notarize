import { type Finding, finding } from "../tools/shared";
import { WEB_STORE_PUBLISHER_KEY_ID } from "./crx";
import { extensionIdFromPublicKeyDer, publicKeyDerFromManifestKey } from "./extension-id";
import type { ExtensionSource } from "./source";

/**
 * What a Chrome extension package is and what will get in the way of distributing it. The rules here
 * come from Google's extension and Web Store documentation as read on CHROME_DOCS_REVIEWED; anything
 * that rests on developer reports instead says so in its message.
 */

export const CHROME_DOCS_REVIEWED = "2026-12-26";

/** Where the package is headed, which decides how much a `key` or `update_url` matters. */
export const DISTRIBUTION_TARGETS = ["web-store", "unpacked", "self-hosted"] as const;
export type DistributionTarget = (typeof DISTRIBUTION_TARGETS)[number];

export interface ExtensionReport {
  kind: ExtensionSource["kind"];
  name?: string;
  version?: string;
  manifestVersion?: number;
  description?: string;
  permissions: string[];
  optionalPermissions: string[];
  hostPermissions: string[];
  optionalHostPermissions: string[];
  contentScriptMatches: string[];
  hasKey: boolean;
  /** From the manifest `key`, or from the signature of a CRX. Absent when neither pins it. */
  extensionId?: string;
  extensionIdSource?: "manifest key" | "crx signature";
  updateUrl?: string;
  fileCount: number;
  totalBytes: number;
  crx?: {
    version: number;
    proofs: { algorithm: string; keyId: string; isExtensionKey: boolean; signatureValid: boolean }[];
    hasWebStoreProof: boolean;
  };
  findings: Finding[];
}

/** Host patterns the review-process page gives as examples of broad host permissions. */
const BROAD_HOSTS = new Set(["<all_urls>", "*://*/*", "http://*/*", "https://*/*"]);
/** "Sensitive execution permissions" named on the same page; the last two count together with hosts. */
const SENSITIVE = ["tabs", "downloads", "cookies", "webRequest"];

const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];

function validVersion(version: string): boolean {
  const parts = version.split(".");
  if (parts.length < 1 || parts.length > 4) return false;
  return (
    parts.some((p) => p !== "0") && parts.every((p) => /^(0|[1-9]\d{0,4})$/.test(p) && Number(p) <= 65535)
  );
}

function cleanRef(ref: string): string {
  return ref
    .replace(/[?#].*$/, "")
    .replace(/\/{2,}/g, "/")
    .replace(/^(?:\.?\/)+/, "");
}

/** Manifest fields whose files Chrome checks when it loads the extension; the rest only fail when used. */
const CHECKED_AT_LOAD = /^(?:icons|background\.|content_scripts\[|[a-z_]+\.default_icon)/;

/** Every file the manifest names, with the manifest field it came from. */
export function referencedFiles(m: Record<string, any>): { field: string; file: string }[] {
  const out: { field: string; file: string }[] = [];
  const add = (field: string, v: unknown) => {
    if (typeof v === "string" && v && !/^[a-z][a-z0-9+.-]*:/i.test(v)) out.push({ field, file: cleanRef(v) });
  };
  const addAll = (field: string, v: unknown) => {
    if (typeof v === "string") add(field, v);
    else if (Array.isArray(v)) for (const x of v) add(field, x);
    else if (v && typeof v === "object") for (const x of Object.values(v)) add(field, x);
  };
  add("background.service_worker", m.background?.service_worker);
  add("background.page", m.background?.page);
  addAll("background.scripts", m.background?.scripts);
  for (const key of ["action", "browser_action", "page_action"]) {
    add(`${key}.default_popup`, m[key]?.default_popup);
    addAll(`${key}.default_icon`, m[key]?.default_icon);
  }
  addAll("icons", m.icons);
  add("options_page", m.options_page);
  add("options_ui.page", m.options_ui?.page);
  add("side_panel.default_path", m.side_panel?.default_path);
  add("devtools_page", m.devtools_page);
  addAll("chrome_url_overrides", m.chrome_url_overrides);
  addAll("sandbox.pages", m.sandbox?.pages);
  if (Array.isArray(m.content_scripts))
    m.content_scripts.forEach((cs: any, i: number) => {
      addAll(`content_scripts[${i}].js`, cs?.js);
      addAll(`content_scripts[${i}].css`, cs?.css);
    });
  if (Array.isArray(m.declarative_net_request?.rule_resources))
    for (const r of m.declarative_net_request.rule_resources)
      add("declarative_net_request.rule_resources", r?.path);
  return out;
}

const REMOTE_IN_HTML = /<script\b[^>]*\bsrc\s*=\s*["']?\s*(?:https?:)?\/\//i;
const REMOTE_IN_JS = /\b(?:importScripts|import)\s*\(\s*["'`]https?:\/\/|\bfrom\s+["']https?:\/\//;
const SCAN_FILE_BYTES = 2 * 1024 * 1024;
const SCAN_TOTAL_BYTES = 24 * 1024 * 1024;

/** Files that load script from a server. A text search, so it can miss code and flag dead code. */
async function remoteCodeHits(src: ExtensionSource): Promise<string[]> {
  const hits: string[] = [];
  let budget = SCAN_TOTAL_BYTES;
  for (const f of src.files) {
    const isHtml = /\.html?$/i.test(f.name);
    if (!isHtml && !/\.(m?js)$/i.test(f.name)) continue;
    if (f.size > SCAN_FILE_BYTES || f.size > budget) continue;
    budget -= f.size;
    const text = (await f.read(SCAN_FILE_BYTES)).toString("utf8");
    if ((isHtml ? REMOTE_IN_HTML : REMOTE_IN_JS).test(text)) hits.push(f.name);
    if (hits.length >= 10) break;
  }
  return hits;
}

export async function analyzeExtension(
  src: ExtensionSource,
  target?: DistributionTarget,
): Promise<ExtensionReport> {
  const findings: Finding[] = [];
  const names = new Set(src.files.map((f) => f.name));
  const report: ExtensionReport = {
    kind: src.kind,
    permissions: [],
    optionalPermissions: [],
    hostPermissions: [],
    optionalHostPermissions: [],
    contentScriptMatches: [],
    hasKey: false,
    fileCount: src.files.length,
    totalBytes: src.files.reduce((n, f) => n + f.size, 0),
    findings,
  };
  const forStore = target === "web-store";
  // Review only happens on the Web Store: for an unpacked install these are facts, not obstacles.
  const reviewSeverity = target === "unpacked" ? "info" : "warning";

  if (src.crx) {
    report.extensionId = src.crx.extensionId;
    report.extensionIdSource = "crx signature";
    report.crx = {
      version: src.crx.version,
      proofs: src.crx.proofs.map(({ publicKeyDer: _der, ...p }) => p),
      hasWebStoreProof: src.crx.hasWebStoreProof,
    };
    if (src.crx.version !== 3)
      findings.push(
        finding(
          "error",
          `CRX${src.crx.version} file: current Chrome only reads CRX3.`,
          "Repack it with chrome_extension_package action=crx.",
        ),
      );
    else if (!src.crx.proofs.some((p) => p.isExtensionKey && p.signatureValid))
      findings.push(
        finding("error", "The CRX signature does not verify against its own key; Chrome will reject it."),
      );
    if (!src.crx.hasWebStoreProof)
      findings.push(
        finding(
          forStore ? "info" : "warning",
          `Self-signed CRX (no proof from the Chrome Web Store key ${WEB_STORE_PUBLISHER_KEY_ID}). Chrome on macOS and Windows only installs extensions that come from the Chrome Web Store, so opening or dragging this file there fails with CRX_REQUIRED_PROOF_MISSING. It installs on Linux, and through enterprise policy on managed machines.`,
          "For a Mac: load the folder unpacked (chrome_extension_install), or publish it Private or Unlisted on the Web Store (chrome_web_store).",
        ),
      );
  }

  if (!src.manifest) {
    findings.push(
      finding(
        "error",
        src.nestedManifest
          ? `manifest.json is not at the root of the package (found ${src.nestedManifest}). Chrome reports "${src.manifestProblem}", and the Web Store cannot parse the upload.`
          : `${src.manifestProblem}.`,
        src.nestedManifest
          ? "Package the folder that holds manifest.json, not its parent: chrome_extension_package action=zip path=<that folder>."
          : src.manifestProblem?.startsWith("Manifest is not valid JSON")
            ? "Fix the syntax error in manifest.json."
            : "Point at the folder that directly contains manifest.json (for a bundler, its output folder such as dist/).",
      ),
    );
    return report;
  }

  const m = src.manifest as Record<string, any>;
  if (src.manifestHasComments)
    findings.push(
      finding(
        "info",
        "manifest.json contains comments. Chrome accepts them; strict JSON tools (and scripts that edit the manifest) do not.",
      ),
    );

  // ---- identity
  report.manifestVersion = typeof m.manifest_version === "number" ? m.manifest_version : undefined;
  report.name = typeof m.name === "string" ? m.name : undefined;
  report.version = typeof m.version === "string" ? m.version : undefined;
  report.description = typeof m.description === "string" ? m.description : undefined;
  if (report.manifestVersion === undefined)
    findings.push(
      finding("error", "manifest_version is missing or not a number.", 'Set "manifest_version": 3.'),
    );
  else if (report.manifestVersion < 3)
    findings.push(
      finding(
        "error",
        `Manifest V${report.manifestVersion}: Chrome 139 and later do not run Manifest V2 extensions, and the Chrome Web Store stopped accepting new ones in 2022 and removed the rest on 2026-08-31.`,
        "Migrate to Manifest V3 (developer.chrome.com/docs/extensions/develop/migrate).",
      ),
    );
  else if (report.manifestVersion > 3)
    findings.push(
      finding("warning", `manifest_version ${report.manifestVersion} is newer than this check knows.`),
    );
  if (!report.name)
    findings.push(finding("error", "name is missing (Chrome: Required value 'name' is missing or invalid)."));
  else if (!report.name.startsWith("__MSG_") && report.name.length > 75)
    findings.push(finding("error", `name is ${report.name.length} characters; the maximum is 75.`));
  if (!report.version)
    findings.push(
      finding("error", "version is missing (Chrome: Required value 'version' is missing or invalid)."),
    );
  else if (!validVersion(report.version))
    findings.push(
      finding(
        "error",
        `version "${report.version}" is not valid: use one to four dot-separated integers from 0 to 65535, with no leading zeros and at least one nonzero component.`,
        'Put a display string such as "1.2.0-beta" in version_name instead.',
      ),
    );
  if (report.description && !report.description.startsWith("__MSG_") && report.description.length > 132)
    findings.push(
      finding("error", `description is ${report.description.length} characters; the maximum is 132.`),
    );
  if (!report.description)
    findings.push(
      finding(
        forStore ? "error" : "info",
        "No description. The Chrome Web Store requires one (132 characters at most).",
      ),
    );

  // ---- permissions
  report.permissions = strings(m.permissions);
  report.optionalPermissions = strings(m.optional_permissions);
  report.hostPermissions = strings(m.host_permissions);
  report.optionalHostPermissions = strings(m.optional_host_permissions);
  report.contentScriptMatches = [
    ...new Set(
      (Array.isArray(m.content_scripts) ? m.content_scripts : []).flatMap((cs: any) => strings(cs?.matches)),
    ),
  ] as string[];
  // Manifest V2 kept host patterns in `permissions`.
  const hostLike = [
    ...report.hostPermissions,
    ...report.contentScriptMatches,
    ...report.permissions.filter((p) => p.includes("/") || p === "<all_urls>"),
  ];
  const broad = [...new Set(hostLike.filter((h) => BROAD_HOSTS.has(h)))];
  if (broad.length)
    findings.push(
      finding(
        reviewSeverity,
        `Broad host access (${broad.join(", ")}). The Web Store review-process page lists broad host permissions among the things that lengthen review, and users see "Read and change all your data on all websites".`,
        "Name the sites the extension needs, or use activeTab or optional_host_permissions requested at run time.",
      ),
    );
  if (report.permissions.includes("debugger"))
    findings.push(
      finding(
        reviewSeverity,
        "Requests `debugger`, which gives the extension the Chrome DevTools Protocol on any tab it attaches to. Expect closer review and be ready to justify it in the dashboard's privacy tab; Chrome also shows users a banner while it is attached. (The review-process page names tabs, downloads, cookies and webRequest as sensitive; it does not list debugger, so how much longer review takes is not documented.)",
        "Keep it only if the extension cannot work through scripting or declarativeNetRequest; consider optional_permissions.",
      ),
    );
  const sensitive = SENSITIVE.filter((p) => report.permissions.includes(p));
  if (sensitive.length)
    findings.push(
      finding(
        "info",
        `Requests ${sensitive.join(", ")}: the review-process page calls these sensitive execution permissions (cookies and webRequest when combined with host access), which can lengthen review.`,
      ),
    );

  // ---- remotely hosted code
  const csp =
    typeof m.content_security_policy === "string"
      ? m.content_security_policy
      : m.content_security_policy?.extension_pages;
  if (report.manifestVersion === 3 && typeof csp === "string") {
    const scriptSrc =
      /(?:^|;)\s*script-src\b(?=\s|;|$)([^;]*)/i.exec(csp)?.[1] ??
      /(?:^|;)\s*default-src\b(?=\s|;|$)([^;]*)/i.exec(csp)?.[1] ??
      "";
    if (/https?:\/\/(?!localhost|127\.0\.0\.1)/i.test(scriptSrc) || /'unsafe-eval'/.test(scriptSrc))
      findings.push(
        finding(
          "error",
          `content_security_policy for extension pages allows remote or eval'd script (${scriptSrc.trim()}). Manifest V3 forbids remotely hosted code and Chrome rejects the value as an insecure CSP.`,
          "Bundle the script into the extension and remove the remote source.",
        ),
      );
  }
  const remote = await remoteCodeHits(src);
  if (remote.length)
    findings.push(
      finding(
        report.manifestVersion === 3 ? reviewSeverity : "info",
        `Possible remotely hosted code in ${remote.join(", ")} (a script tag, import or importScripts with an http(s) URL). Manifest V3 requires all executed code to ship inside the package, and the Web Store rejects extensions that load it from a server. This is a text search: confirm by reading the file.`,
        "Bundle the dependency instead of loading it at run time.",
      ),
    );

  // ---- icons and referenced files
  const icons = m.icons && typeof m.icons === "object" ? (m.icons as Record<string, unknown>) : undefined;
  if (!icons || !Object.keys(icons).length)
    findings.push(
      finding(
        forStore ? "error" : "warning",
        "No icons. The Chrome Web Store requires the icons key; without it Chrome shows a generic puzzle piece.",
        'Add "icons": {"16": …, "48": …, "128": …} with PNG files.',
      ),
    );
  else if (!icons["128"])
    findings.push(
      finding(
        "warning",
        "icons has no 128-pixel entry, the size used at install time and by the Web Store listing.",
      ),
    );
  const missing = referencedFiles(m).filter((r) => r.file && !names.has(r.file));
  for (const r of missing.slice(0, 20)) {
    const atLoad = CHECKED_AT_LOAD.test(r.field);
    findings.push(
      finding(
        atLoad ? "error" : "warning",
        atLoad
          ? `${r.field} names ${r.file}, which is not in the package (Chrome: Could not load …).`
          : `${r.field} names ${r.file}, which is not in the package; that page will not open.`,
        src.kind === "directory"
          ? "Build the extension first, or fix the path."
          : "Rebuild the package from the built folder.",
        r.file,
      ),
    );
  }

  // ---- locales
  const hasLocales = src.files.some((f) => f.name.startsWith("_locales/"));
  if (typeof m.default_locale === "string") {
    if (!names.has(`_locales/${m.default_locale}/messages.json`))
      findings.push(
        finding(
          "error",
          `default_locale is "${m.default_locale}" but _locales/${m.default_locale}/messages.json is missing (Chrome: Default locale was specified, but _locales subtree is missing).`,
        ),
      );
  } else if (hasLocales)
    findings.push(
      finding(
        "error",
        "_locales exists but default_locale is not set (Chrome: Localization used, but default_locale wasn't specified in the manifest).",
        'Add "default_locale": "en".',
      ),
    );

  // ---- files that should not ship, or that Chrome refuses
  const top = new Set(src.files.map((f) => f.name.split("/")[0]));
  const reserved = [...top].filter(
    (n) =>
      n.startsWith("_") &&
      n !== "_locales" &&
      n !== "_platform_specific" &&
      !(src.kind !== "directory" && n === "_metadata"),
  );
  if (reserved.length)
    findings.push(
      finding(
        src.kind === "directory" || reserved.some((n) => n !== "__MACOSX") ? "error" : "warning",
        `Top-level names starting with "_" (${reserved.join(", ")}): Chrome refuses to load such a folder unpacked ("Filenames starting with "_" are reserved for use by the system").${reserved.includes("__MACOSX") ? " __MACOSX is what Finder's Compress adds to a zip." : ""}${reserved.includes("_metadata") ? " _metadata is written by Chrome into installed copies; it must not be in your source folder." : ""}`,
        src.kind === "directory"
          ? "Delete or rename them."
          : "Build the zip with chrome_extension_package action=zip, which leaves them out.",
      ),
    );
  const dotfiles = src.files.filter((f) => f.name.split("/").some((seg) => seg.startsWith(".")));
  if (dotfiles.length)
    findings.push(
      src.kind === "directory"
        ? finding(
            "info",
            `${dotfiles.length} dotfile(s) in the folder (${dotfiles
              .slice(0, 3)
              .map((f) => f.name)
              .join(
                ", ",
              )}${dotfiles.length > 3 ? ", …" : ""}). chrome_extension_package action=zip leaves them out; an unpacked install reads the folder as it is.`,
          )
        : finding(
            "warning",
            `The package contains ${dotfiles.length} dotfile(s) (${dotfiles
              .slice(0, 3)
              .map((f) => f.name)
              .join(
                ", ",
              )}${dotfiles.length > 3 ? ", …" : ""}). Everything in a published package is readable by every user: make sure none holds a secret.`,
            "Rebuild with chrome_extension_package action=zip, which excludes dotfiles.",
          ),
    );
  const maps = src.files.filter((f) => f.name.endsWith(".map"));
  if (maps.length)
    findings.push(
      finding(
        "info",
        `${maps.length} source map(s), ${Math.round(maps.reduce((n, f) => n + f.size, 0) / 1024)} KB. They help reviewers read minified code and expose your sources to users; chrome_extension_package action=zip include_source_maps=false drops them.`,
      ),
    );

  // ---- key and update_url
  if (typeof m.key === "string" && m.key) {
    report.hasKey = true;
    try {
      const id = extensionIdFromPublicKeyDer(publicKeyDerFromManifestKey(m.key));
      if (src.crx && src.crx.extensionId !== id)
        findings.push(
          finding(
            "warning",
            `The manifest key gives ${id} but the CRX is signed as ${src.crx.extensionId}; Chrome uses the signature.`,
          ),
        );
      else if (!src.crx) {
        report.extensionId = id;
        report.extensionIdSource = "manifest key";
      }
      findings.push(
        forStore
          ? finding(
              "warning",
              `manifest.json has a key (ID ${id}). The Web Store keeps one key per item: it is fine only if it is the key the dashboard shows for this item (Package tab, View public key). Developers report a first upload being rejected with "key field is not allowed in manifest" and an update being rejected when the key is not the item's; Google's documentation does not state the rule.`,
              "chrome_extension_package action=zip strip_key=true writes the upload without it and leaves your source alone. Compare IDs with chrome_web_store action=status.",
            )
          : finding("info", `manifest.json has a key, so an unpacked install always gets the ID ${id}.`),
      );
    } catch (e) {
      findings.push(finding("error", (e as Error).message));
    }
  } else if (!src.crx && target !== "web-store")
    findings.push(
      finding(
        "info",
        "No key in manifest.json: Chrome gives an unpacked install an ID that is not tied to a key you hold, so it can differ between machines and folders.",
        "To pin it: chrome_extension_package action=generate_key, then add the returned key to manifest.json.",
      ),
    );
  if (typeof m.update_url === "string" && m.update_url) {
    report.updateUrl = m.update_url;
    const store = /^https:\/\/clients2\.google\.com\/service\/update2\/crx/.test(m.update_url);
    if (forStore && !store)
      findings.push(
        finding(
          "warning",
          `update_url points at ${m.update_url}. That key is for extensions hosted outside the Web Store; the store serves updates itself and writes its own update_url into the package it publishes.`,
          "Remove update_url from the manifest you upload.",
        ),
      );
    else if (target === "self-hosted" && store)
      findings.push(
        finding(
          "warning",
          "update_url is the Web Store's; a self-hosted CRX needs your own update manifest URL.",
        ),
      );
  } else if (target === "self-hosted")
    findings.push(
      finding(
        "warning",
        "No update_url: a self-hosted extension only updates when it names an HTTPS URL of an update manifest (XML). On Windows and macOS that URL must be the Chrome Web Store's, so self-hosting applies to Linux and to managed machines.",
      ),
    );

  return report;
}
