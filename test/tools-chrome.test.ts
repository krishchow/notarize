import { generateKeyPairSync } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseCrx } from "../src/chrome/crx";
import { extensionIdFromPublicKeyDer, publicKeyDerFromPem } from "../src/chrome/extension-id";
import { readZip, writeZip } from "../src/chrome/zip";
import { parseAutoConfirm } from "../src/core/confirm";
import { FakeRunner } from "../src/core/fake-runner";
import { dragSourceHelperArgs, preferencesPath, readDeveloperMode } from "../src/tools/chrome-extension";
import { call, callConfirmed, connect, FAKE_GOOGLE_ACCESS_TOKEN, fakeGoogle, makeCtx } from "./helpers";

const PUBLISHED_KEY =
  "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA39Lr82J1eer+RvXeQG6HYHb2A6xU/83bcIyOcu+Wu2vYO/jbBvlD3m/xqrU4xSXJ/uAC1XY/YtlRs2X2RE1XiYMMlnqw27QdI5tVcSnKedmTFNAsnSaQ/OZT5tzH3HntLDfrFof5BC5RmFuie+kQKGTh673JW0ZdKTUsW406Fckagl9WpPL+qp3Gah3Jw02zxfQX9yUd5gJHYvv8T31DO9+HsI8lPeEjanURY59rRUfg3JKy1aPfts6eISy9kpHC+LrRSHU2Zp5AuUkOh8qEg6DoHFwBNYX20bdd6ekj0OZiIz/9xj9ceNhAr85QYB0641Tzhs3Tg96k56VNwjdN2QIDAQAB";
const PUBLISHED_ID = "fmkadmapgofadopljbjfkapdkoienihi";
const PUBLISHER = "a1b2c3d4-e5f6-7890-abcd-ef1234567890";
const ITEM = `publishers/${PUBLISHER}/items/${PUBLISHED_ID}`;

const MANIFEST = {
  manifest_version: 3,
  name: "Bridge Example",
  version: "1.4.0",
  description: "An example.",
  icons: { "128": "icon.png" },
  background: { service_worker: "sw.js" },
};

async function makeExtension(extra: Record<string, string> = {}, manifest: object = MANIFEST) {
  const dir = join(await mkdtemp(join(tmpdir(), "cx-")), "dist");
  const files = { "manifest.json": JSON.stringify(manifest), "sw.js": "//", "icon.png": "png", ...extra };
  for (const [name, data] of Object.entries(files)) {
    await mkdir(join(dir, name, ".."), { recursive: true });
    await writeFile(join(dir, name), data);
  }
  return dir;
}

const CWS_SECRETS = {
  CWS_CLIENT_ID: "client-id-1",
  CWS_CLIENT_SECRET: "GOCSPX-very-secret",
  CWS_REFRESH_TOKEN: "1//refresh-token-value",
};
const SECRET_VALUES = /GOCSPX-very-secret|1\/\/refresh-token-value|ya29\.fake-access-token|PRIVATE KEY/;

async function storeSetup(routes: Parameters<typeof fakeGoogle>[0] = {}, env: NodeJS.ProcessEnv = {}) {
  const google = fakeGoogle(routes);
  const { ctx, home } = await makeCtx({
    fetch: google.fetch,
    env: { CWS_PUBLISHER_ID: PUBLISHER, CWS_ITEM_ID: PUBLISHED_ID, ...CWS_SECRETS, ...env },
  });
  return { client: await connect(ctx), google, ctx, home };
}

async function uploadZip(manifest: object = MANIFEST) {
  const file = join(await mkdtemp(join(tmpdir(), "cx-")), "bridge-example-1.4.0.zip");
  await writeFile(
    file,
    writeZip([
      { name: "manifest.json", data: Buffer.from(JSON.stringify(manifest)) },
      { name: "sw.js", data: Buffer.from("//") },
      { name: "icon.png", data: Buffer.from("png") },
    ]),
  );
  return file;
}

describe("chrome_extension_inspect", () => {
  it("reports identity, permissions, the pinned ID and distribution findings without a Mac", async () => {
    const dir = await makeExtension(
      {},
      { ...MANIFEST, key: PUBLISHED_KEY, permissions: ["debugger"], host_permissions: ["<all_urls>"] },
    );
    const { ctx } = await makeCtx({ isMac: false });
    const r = await call(await connect(ctx), "chrome_extension_inspect", {
      action: "inspect",
      path: dir,
      target: "web-store",
    });
    expect(r.isError).toBe(false);
    expect(r.text).toMatch(/Bridge Example 1\.4\.0 — Manifest V3 — directory, 3 files/);
    expect(r.text).toMatch(new RegExp(`Extension ID: ${PUBLISHED_ID} \\(from the manifest key\\)`));
    expect(r.text).toMatch(/Host permissions: <all_urls>/);
    expect(r.text).toMatch(/⚠ Broad host access/);
    expect(r.text).toMatch(/⚠ Requests `debugger`/);
    expect(r.text).toMatch(/⚠ manifest\.json has a key/);
    expect(r.data).toMatchObject({ extensionId: PUBLISHED_ID, hasKey: true, manifestVersion: 3 });
    expect(r.data.next_steps.join("\n")).toMatch(
      /chrome_extension_install path=.*chrome_extension_package action=zip/s,
    );
  });

  it("derives an ID from a pasted key, a folder and a private-key PEM without returning the private key", async () => {
    const { ctx } = await makeCtx();
    const client = await connect(ctx);
    const pasted = await call(client, "chrome_extension_inspect", {
      action: "id",
      manifest_key: PUBLISHED_KEY,
    });
    expect(pasted.data).toMatchObject({ extension_id: PUBLISHED_ID, manifest_key: PUBLISHED_KEY });

    const dir = await makeExtension({}, { ...MANIFEST, key: PUBLISHED_KEY });
    expect(
      (await call(client, "chrome_extension_inspect", { action: "id", path: dir })).data.extension_id,
    ).toBe(PUBLISHED_ID);
    expect(
      (await call(client, "chrome_extension_inspect", { action: "id", path: join(dir, "manifest.json") }))
        .data.extension_id,
    ).toBe(PUBLISHED_ID);

    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const pem = privateKey.export({ type: "pkcs1", format: "pem" }) as string;
    const pemPath = join(await mkdtemp(join(tmpdir(), "cx-")), "ext.pem");
    await writeFile(pemPath, pem);
    const fromPem = await call(client, "chrome_extension_inspect", { action: "id", path: pemPath });
    expect(fromPem.data.extension_id).toBe(extensionIdFromPublicKeyDer(publicKeyDerFromPem(pem)));
    expect(fromPem.data.source).toBe("the PEM key");
    expect(fromPem.text + JSON.stringify(fromPem.data)).not.toMatch(/PRIVATE KEY/);

    const noKey = await call(client, "chrome_extension_inspect", {
      action: "id",
      path: await makeExtension(),
    });
    expect(noKey.isError).toBe(true);
    expect(noKey.text).toMatch(/Chrome extension key: manifest\.json has no key/);
  });
});

describe("chrome_extension_package", () => {
  it("zips a folder for the Web Store, leaving out dotfiles, keys and reserved names", async () => {
    const dir = await makeExtension(
      {
        ".env": "PAIRING_SECRET=1",
        ".git/HEAD": "ref",
        "signing.pem": "-----BEGIN PRIVATE KEY-----",
        "_metadata/verified_contents.json": "{}",
        "sw.js.map": "{}",
        "docs/notes.txt": "x",
      },
      { ...MANIFEST, key: PUBLISHED_KEY },
    );
    const { ctx } = await makeCtx({ isMac: false });
    const client = await connect(ctx);
    const { result: r } = await callConfirmed(client, "chrome_extension_package", {
      action: "zip",
      path: dir,
      include_source_maps: false,
      strip_key: true,
      exclude: ["docs"],
    });
    expect(r.isError).toBe(false);
    const out = join(dir, "..", "bridge-example-1.4.0.zip");
    expect(r.data).toMatchObject({ output: out, file_count: 3, key_stripped: true, version: "1.4.0" });
    expect(r.data.sha256).toMatch(/^[0-9a-f]{64}$/);
    const entries = readZip(await readFile(out));
    expect(entries.map((e) => e.name)).toEqual(["icon.png", "manifest.json", "sw.js"]);
    expect(JSON.parse(entries[1].data().toString())).not.toHaveProperty("key");
    expect(JSON.parse(await readFile(join(dir, "manifest.json"), "utf8")).key).toBe(PUBLISHED_KEY);
    expect(r.data.excluded.map((e: { file: string; why: string }) => `${e.file}: ${e.why}`).sort()).toEqual([
      ".env: dotfile",
      ".git/HEAD: dotfile",
      "_metadata/verified_contents.json: reserved name",
      "docs/notes.txt: exclude",
      "signing.pem: a .pem key must never ship inside the package",
      "sw.js.map: source map",
    ]);
    expect(r.text).not.toMatch(/manifest\.json has a key/);
    expect(r.data.next_steps[0]).toMatch(/chrome_web_store action=upload/);

    // Replacing the file is a state change the user sees first.
    const again = await call(client, "chrome_extension_package", { action: "zip", path: dir });
    expect(again.data.status).toBe("preview");
    expect(again.text).toMatch(/already exists and will be replaced/);
    expect(again.text).toMatch(/Left out signing\.pem/);
    const { result } = await callConfirmed(client, "chrome_extension_package", { action: "zip", path: dir });
    expect(result.data.key_stripped).toBe(false);
    expect(result.text).toMatch(/⚠ manifest\.json has a key/);
  });

  it("previews creation and refuses a new file that appeared after the preview", async () => {
    const { ctx, home } = await makeCtx();
    const client = await connect(ctx);
    const output_path = join(home, "out.zip");
    const args = { action: "zip", path: await makeExtension(), output_path };
    const preview = await call(client, "chrome_extension_package", args);
    expect(preview.data.status).toBe("preview");
    expect(existsSync(output_path)).toBe(false);
    await writeFile(output_path, "other");
    const changed = await call(client, "chrome_extension_package", {
      ...args,
      confirm_token: preview.data.confirm_token,
    });
    expect(changed.isError).toBe(true);
    expect(await readFile(output_path, "utf8")).toBe("other");
  });

  it("excludes the actual signing key and aliases and refuses to overwrite it", async () => {
    const { ctx } = await makeCtx();
    const client = await connect(ctx);
    const path = await makeExtension();
    const key_path = join(path, "signing.key");
    await callConfirmed(client, "chrome_extension_package", {
      action: "generate_key",
      output_path: key_path,
    });
    const original = await readFile(key_path);
    const alias = join(path, "alias.txt");
    await symlink(key_path, alias);
    const args = { action: "crx", path, key_path };
    const { result } = await callConfirmed(client, "chrome_extension_package", args);
    expect(readZip(parseCrx(await readFile(result.data.output)).zip).map((e) => e.name)).toEqual([
      "icon.png",
      "manifest.json",
      "sw.js",
    ]);
    for (const output_path of [key_path, alias]) {
      const refused = await call(client, "chrome_extension_package", { ...args, output_path });
      expect(refused.text).toContain("would overwrite the signing key");
    }
    expect(await readFile(key_path)).toEqual(original);
  });

  it("refuses to package a folder with no manifest at its root", async () => {
    const dir = await makeExtension();
    const { ctx } = await makeCtx();
    const r = await call(await connect(ctx), "chrome_extension_package", {
      action: "zip",
      path: join(dir, ".."),
    });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/manifest\.json is not at the root of the package \(found dist\/manifest\.json\)/);
  });

  it("generates a key only after confirmation, 0600, and never returns or overwrites it", async () => {
    const { ctx, home } = await makeCtx({ isMac: false });
    const client = await connect(ctx);
    const out = join(home, "bridge.pem");
    const { preview, result } = await callConfirmed(client, "chrome_extension_package", {
      action: "generate_key",
      output_path: out,
    });
    expect(preview.text).toMatch(/Keep this file outside the extension folder/);
    expect(preview.data.destructive).toBe(false);
    expect(result.isError).toBe(false);
    const pem = await readFile(out, "utf8");
    expect(pem).toMatch(/^-----BEGIN PRIVATE KEY-----/);
    expect((await stat(out)).mode & 0o777).toBe(0o600);
    const id = extensionIdFromPublicKeyDer(publicKeyDerFromPem(pem));
    expect(result.data).toMatchObject({ private_key_path: out, extension_id: id });
    expect(result.data.manifest_key).toMatch(/^MII[A-Za-z0-9+/]+=*$/);
    expect(result.text + JSON.stringify(result.data)).not.toMatch(/PRIVATE KEY/);
    expect(result.text).not.toContain(pem.split("\n")[1]);

    const again = await call(client, "chrome_extension_package", {
      action: "generate_key",
      output_path: out,
    });
    expect(again.isError).toBe(true);
    expect(again.text).toMatch(/Chrome extension key: .*already exists and will not be overwritten/);
    expect(await readFile(out, "utf8")).toBe(pem);
  });

  it("signs a CRX3 after confirmation and says where it does and does not install", async () => {
    const dir = await makeExtension({ ".env": "x" });
    const { ctx, home, runner } = await makeCtx({ isMac: false });
    const client = await connect(ctx);
    const keyPath = join(home, "bridge.pem");
    await callConfirmed(client, "chrome_extension_package", { action: "generate_key", output_path: keyPath });
    const pem = await readFile(keyPath, "utf8");
    const args = { action: "crx", path: dir, key_path: keyPath };
    const { preview, result } = await callConfirmed(client, "chrome_extension_package", args);
    expect(preview.text).toMatch(/does not install in Chrome on macOS or Windows/);
    expect(preview.text).toMatch(/the key is read, never copied or printed/);
    expect(existsSync(join(dir, "..", "bridge-example-1.4.0.crx"))).toBe(true);
    expect(result.isError).toBe(false);
    const id = extensionIdFromPublicKeyDer(publicKeyDerFromPem(pem));
    expect(result.data).toMatchObject({ extension_id: id, file_count: 3 });
    const crx = parseCrx(await readFile(result.data.output));
    expect(crx.extensionId).toBe(id);
    expect(crx.proofs[0]).toMatchObject({ isExtensionKey: true, signatureValid: true });
    expect(readZip(crx.zip).map((e) => e.name)).toEqual(["icon.png", "manifest.json", "sw.js"]);
    expect(result.text).toMatch(/CRX_REQUIRED_PROOF_MISSING/);
    expect(result.text + JSON.stringify(result.data) + preview.text).not.toMatch(/PRIVATE KEY/);
    // Written in Node: no command is run, so there is nothing for a shell to interpret.
    expect(runner.calls).toHaveLength(0);

    const inspected = await call(client, "chrome_extension_inspect", {
      action: "inspect",
      path: result.data.output,
    });
    expect(inspected.text).toMatch(/CRX3: 1 signature\(s\), self-signed/);
    expect(
      (await call(client, "chrome_extension_inspect", { action: "id", path: result.data.output })).data,
    ).toMatchObject({ extension_id: id, source: "the CRX signature" });

    const missingKey = await call(client, "chrome_extension_package", { action: "crx", path: dir });
    expect(missingKey.isError).toBe(true);
    expect(missingKey.text).toMatch(/key_path is required/);
  });
});

describe("chrome_extension_install", () => {
  async function prefs(home: string, value: unknown, browser: "chrome" | "brave" = "chrome") {
    const path = preferencesPath(home, browser, "Default");
    await mkdir(join(path, ".."), { recursive: true });
    await writeFile(
      path,
      JSON.stringify({ extensions: { ui: { developer_mode: value } }, profile: { name: "x" } }),
    );
    return path;
  }

  it("previews, then copies the path, opens the extensions page and returns the remaining steps", async () => {
    const dir = await makeExtension(
      {},
      { ...MANIFEST, key: PUBLISHED_KEY, permissions: ["debugger"], host_permissions: ["<all_urls>"] },
    );
    const runner = new FakeRunner().on("pbcopy", [], {}).on("osascript", ["-e"], {});
    const { ctx, home } = await makeCtx({ runner });
    await prefs(home, true);
    const client = await connect(ctx);
    const { preview, result } = await callConfirmed(client, "chrome_extension_install", { path: dir });
    expect(preview.text).toMatch(
      /Open Google Chrome on chrome:\/\/extensions to load Bridge Example unpacked/,
    );
    expect(preview.text).toMatch(/\$ osascript -e 'tell application "Google Chrome"'/);
    expect(preview.text).toMatch(/Developer mode is on\./);
    // Review findings are about the Web Store; an unpacked install is not warned about them.
    expect(preview.data.warnings).toEqual([]);
    expect(preview.data.destructive).toBe(false);

    expect(runner.calls.map((c) => c.cmd)).toEqual(["pbcopy", "osascript"]);
    expect(runner.calls[0].opts.stdin).toBe(dir);
    expect(runner.calls[1].args).toEqual([
      "-e",
      'tell application "Google Chrome"',
      "-e",
      "activate",
      "-e",
      "if (count of windows) = 0 then make new window",
      "-e",
      'tell front window to make new tab with properties {URL:"chrome://extensions"}',
      "-e",
      "end tell",
    ]);
    expect(result.isError).toBe(false);
    expect(result.data).toMatchObject({
      folder: dir,
      browser: "Google Chrome",
      developer_mode: "on",
      page_opened: true,
      clipboard: true,
      extension_id: PUBLISHED_ID,
    });
    expect(result.data.remaining_steps).toHaveLength(2);
    expect(result.data.remaining_steps[0]).toMatch(/Click "Load unpacked".*Cmd\+Shift\+G, paste/);
    expect(result.data.remaining_steps[1]).toContain(`with ID ${PUBLISHED_ID}`);
    expect(result.text).not.toMatch(/Turn on "Developer mode"/);
  });

  it("adds the Developer mode step when it is off, for the chosen browser", async () => {
    const dir = await makeExtension();
    const runner = new FakeRunner().on("pbcopy", [], {}).on("osascript", ["-e"], {});
    const { ctx, home } = await makeCtx({ runner });
    await prefs(home, false, "brave");
    const { result } = await callConfirmed(await connect(ctx), "chrome_extension_install", {
      path: dir,
      browser: "brave",
    });
    expect(runner.calls[1].args[1]).toBe('tell application "Brave Browser"');
    expect(result.data.developer_mode).toBe("off");
    expect(result.data.remaining_steps[0]).toMatch(/^Turn on "Developer mode" \(the switch at the top right/);
    expect(result.data.next_steps.join("\n")).toMatch(/generate_key/);
  });

  it("gives the steps by hand when macOS will not let it control the browser", async () => {
    const dir = await makeExtension();
    const runner = new FakeRunner().on("pbcopy", [], {}).on("osascript", ["-e"], {
      code: 1,
      stderr: "execution error: Not authorized to send Apple events to Google Chrome. (-1743)",
    });
    const { ctx } = await makeCtx({ runner });
    const { result } = await callConfirmed(await connect(ctx), "chrome_extension_install", { path: dir });
    expect(result.isError).toBe(false);
    expect(result.data).toMatchObject({ page_opened: false, clipboard: true, developer_mode: "unknown" });
    expect(result.text).toMatch(/macOS blocked the request to control the browser/);
    expect(result.text).not.toMatch(/DMG/);
    expect(result.data.remaining_steps[0]).toMatch(
      /open chrome:\/\/extensions \(type it in the address bar\)/,
    );
    expect(result.data.remaining_steps[1]).toMatch(/Turn on "Developer mode".* if it is not already on/);
  });

  it("refuses a folder Chrome would not load, a file, and a non-Mac host, before touching anything", async () => {
    const runner = new FakeRunner();
    const { ctx } = await makeCtx({ runner });
    const client = await connect(ctx);
    const dir = await makeExtension();
    const parent = await call(client, "chrome_extension_install", { path: join(dir, "..") });
    expect(parent.isError).toBe(true);
    expect(parent.text).toMatch(/Chrome would refuse to load .*Manifest file is missing or unreadable/s);
    expect(parent.text).toMatch(/Chrome cannot find manifest\.json in the folder/);
    const file = await call(client, "chrome_extension_install", { path: join(dir, "manifest.json") });
    expect(file.text).toMatch(/Load unpacked takes a folder/);
    expect(runner.calls).toHaveLength(0);

    const linux = await makeCtx({ isMac: false });
    const r = await call(await connect(linux.ctx), "chrome_extension_install", { path: dir });
    expect(r.text).toMatch(/requires macOS/);
  });

  it("starts a drag-source helper through the single seam when one is named", async () => {
    const dir = await makeExtension();
    const helperDir = await mkdtemp(join(tmpdir(), "cx-"));
    const helper = join(helperDir, "install-panel");
    await writeFile(helper, "");
    const runner = new FakeRunner().on("pbcopy", [], {}).on("osascript", ["-e"], {}).on(helper, [], {});
    const { ctx, home } = await makeCtx({ runner });
    const prefsPath = await prefs(home, true);
    const { preview, result } = await callConfirmed(await connect(ctx), "chrome_extension_install", {
      path: dir,
      helper_path: helper,
    });
    expect(preview.text).toMatch(/Start the drag-source panel/);
    expect(result.data.helper).toBe("started");
    const started = runner.calls.find((c) => c.cmd === helper)!;
    expect(started.args).toEqual(
      dragSourceHelperArgs({
        folder: dir,
        name: "Bridge Example",
        browser: "chrome",
        developerMode: "on",
        preferencesPath: prefsPath,
      }),
    );
    expect(started.args).toEqual([
      "--folder",
      dir,
      "--name",
      "Bridge Example",
      "--browser-bundle-id",
      "com.google.Chrome",
      "--dev-mode",
      "on",
      "--prefs",
      prefsPath,
    ]);
  });

  it("never starts a supplied helper under safe auto-confirmation", async () => {
    const { ctx, runner, home } = await makeCtx({ policy: parseAutoConfirm("safe") });
    const helper_path = join(home, "helper");
    await writeFile(helper_path, "");
    const r = await call(await connect(ctx), "chrome_extension_install", {
      path: await makeExtension(),
      helper_path,
    });
    expect(r.data).toMatchObject({ status: "preview", destructive: true });
    expect(runner.calls).toHaveLength(0);
  });

  it("reads only the developer-mode flag from Preferences", async () => {
    const { home } = await makeCtx();
    expect(await readDeveloperMode(await prefs(home, true))).toBe("on");
    expect(await readDeveloperMode(await prefs(home, false))).toBe("off");
    expect(await readDeveloperMode(join(home, "nope"))).toBe("unknown");
    const path = preferencesPath(home, "chrome", "Profile 1");
    expect(path).toBe(join(home, "Library/Application Support/Google/Chrome/Profile 1/Preferences"));
    await mkdir(join(path, ".."), { recursive: true });
    await writeFile(path, "{}");
    expect(await readDeveloperMode(path)).toBe("off");
  });
});

describe("chrome_web_store", () => {
  const status = {
    name: ITEM,
    itemId: PUBLISHED_ID,
    publicKey: PUBLISHED_KEY,
    publishedItemRevisionStatus: {
      state: "PUBLISHED_TO_TESTERS",
      distributionChannels: [{ deployPercentage: 100, crxVersion: "1.3.0" }],
    },
    submittedItemRevisionStatus: {
      state: "PENDING_REVIEW",
      distributionChannels: [{ deployPercentage: 100, crxVersion: "1.3.5" }],
    },
    lastAsyncUploadState: "SUCCEEDED",
    takenDown: false,
    warned: true,
  };

  it("reports what is configured without a network call or a secret", async () => {
    const { client, google } = await storeSetup();
    const r = await call(client, "chrome_web_store", { action: "auth_status" });
    expect(r.text).toMatch(new RegExp(`Publisher: ${PUBLISHER} \\(source: environment\\)`));
    expect(r.text).toMatch(/CWS_CLIENT_ID \(set\), CWS_CLIENT_SECRET \(set\), CWS_REFRESH_TOKEN \(set\)/);
    expect(r.data.ready).toBe(true);
    expect(google.requests).toHaveLength(0);
    expect(r.text + JSON.stringify(r.data)).not.toMatch(SECRET_VALUES);

    const bare = await makeCtx({ env: {} });
    const none = await call(await connect(bare.ctx), "chrome_web_store", { action: "status" });
    expect(none.isError).toBe(true);
    expect(none.text).toMatch(/No Chrome Web Store publisher configured/);
    const partial = await makeCtx({
      env: { CWS_PUBLISHER_ID: PUBLISHER, CWS_ITEM_ID: PUBLISHED_ID, CWS_CLIENT_ID: "x" },
    });
    const missing = await call(await connect(partial.ctx), "chrome_web_store", { action: "status" });
    expect(missing.text).toMatch(
      /Chrome Web Store credentials: CWS_CLIENT_SECRET, CWS_REFRESH_TOKEN are not set/,
    );
  });

  it("reports a missing key as unready and hides malformed credential contents", async () => {
    const { ctx, home } = await makeCtx({ env: CWS_SECRETS });
    const client = await connect(ctx);
    const key = join(home, "service.json");
    await ctx.config.saveChromeWebStoreProfile(
      "test",
      { publisherId: PUBLISHER, itemId: PUBLISHED_ID, serviceAccountKeyPath: key },
      true,
    );
    const ready = await call(client, "chrome_web_store", { action: "auth_status" });
    expect(ready.data.ready).toBe(false);
    await writeFile(key, "EXAMPLE_SECRET_VALUE");
    const r = await call(client, "chrome_web_store", { action: "status" });
    expect(r.isError).toBe(true);
    expect(JSON.stringify(r)).not.toContain("EXAMPLE_SECRET");
  });

  it("invalidates approvals when the default publisher or item changes", async () => {
    const google = fakeGoogle();
    const { ctx } = await makeCtx({ env: CWS_SECRETS, fetch: google.fetch });
    const client = await connect(ctx);
    const original = { publisherId: PUBLISHER, itemId: PUBLISHED_ID };
    for (const args of [{ action: "upload", path: await uploadZip() }, { action: "publish" }]) {
      for (const change of [{ publisherId: "other" }, { itemId: "a".repeat(32) }]) {
        await ctx.config.saveChromeWebStoreProfile("test", original, true);
        const preview = await call(client, "chrome_web_store", args);
        await ctx.config.saveChromeWebStoreProfile("test", { ...original, ...change }, true);
        const r = await call(client, "chrome_web_store", {
          ...args,
          confirm_token: preview.data.confirm_token,
        });
        expect(r.text).toContain("confirm_token does not match");
      }
    }
    expect(google.requests.some((q) => q.method === "POST" && q.host.startsWith("chromewebstore"))).toBe(
      false,
    );
  });

  it("requires a fresh upload approval when bytes change at the same path", async () => {
    const { client, google } = await storeSetup();
    const args = { action: "upload", path: await uploadZip() };
    const preview = await call(client, "chrome_web_store", args);
    await writeFile(args.path, await readFile(await uploadZip({ ...MANIFEST, permissions: ["tabs"] })));
    const r = await call(client, "chrome_web_store", { ...args, confirm_token: preview.data.confirm_token });
    expect(r.text).toContain("confirm_token does not match");
    expect(google.requests.some((q) => q.path.endsWith(":upload"))).toBe(false);
  });

  it("distinguishes the async draft version from an earlier submission", async () => {
    const { client } = await storeSetup({
      [`GET /v2/${ITEM}:fetchStatus`]: { body: status },
      [`POST /upload/v2/${ITEM}:upload`]: { body: { uploadState: "IN_PROGRESS" } },
    });
    const { result } = await callConfirmed(client, "chrome_web_store", {
      action: "upload",
      path: await uploadZip(),
    });
    expect(result.data.version).toBe("1.4.0");
  }, 10000);

  it("warns about immediate release for staged and review-exempt items", async () => {
    for (const skip_review of [true, false]) {
      const { client } = await storeSetup({
        [`GET /v2/${ITEM}:fetchStatus`]: {
          body: skip_review ? {} : { submittedItemRevisionStatus: { state: "STAGED" } },
        },
      });
      const r = await call(client, "chrome_web_store", { action: "publish", skip_review });
      expect(r.data.destructive).toBe(true);
      expect(r.text).toContain("go live immediately");
    }
  });

  it("shows an item's published and submitted revisions and the key that pins its ID", async () => {
    const { client, google } = await storeSetup({ [`GET /v2/${ITEM}:fetchStatus`]: { body: status } });
    const r = await call(client, "chrome_web_store", { action: "status" });
    expect(r.isError).toBe(false);
    expect(r.text).toMatch(/Published: PUBLISHED_TO_TESTERS \(version 1\.3\.0 at 100%\)/);
    expect(r.text).toMatch(/Submitted: PENDING_REVIEW \(version 1\.3\.5 at 100%\)/);
    expect(r.text).toMatch(/WARNED for a policy violation/);
    expect(r.data).toMatchObject({ item_id: PUBLISHED_ID, manifest_key: PUBLISHED_KEY, warned: true });
    expect(google.requests.map((q) => `${q.method} ${q.host}${q.path}`)).toEqual([
      "POST oauth2.googleapis.com/token",
      `GET chromewebstore.googleapis.com/v2/${ITEM}:fetchStatus`,
    ]);
    expect(google.requests[1].headers.authorization).toBe(`Bearer ${FAKE_GOOGLE_ACCESS_TOKEN}`);
    expect(r.text + JSON.stringify(r.data)).not.toMatch(SECRET_VALUES);
  });

  it("uploads a zip only after a destructive preview, warning when the version is not newer", async () => {
    const { client, google } = await storeSetup({
      [`GET /v2/${ITEM}:fetchStatus`]: { body: status },
      [`POST /upload/v2/${ITEM}:upload`]: {
        body: { itemId: PUBLISHED_ID, crxVersion: "1.4.0", uploadState: "SUCCEEDED" },
      },
    });
    const zip = await uploadZip();
    const { preview, result } = await callConfirmed(client, "chrome_web_store", {
      action: "upload",
      path: zip,
    });
    expect(preview.data.destructive).toBe(true);
    expect(preview.text).toMatch(
      /Upload bridge-example-1\.4\.0\.zip \(Bridge Example 1\.4\.0\) to Chrome Web Store item/,
    );
    expect(preview.text).toMatch(/A submission is in review/);
    expect(preview.text).toMatch(/Nothing is submitted for review until chrome_web_store action=publish/);
    expect(preview.text).not.toMatch(/already has/);
    expect(google.requests.some((q) => q.path.endsWith(":upload"))).toBe(true);
    const sent = google.requests.find((q) => q.path.endsWith(":upload"))!;
    expect(Buffer.from(sent.bytes!).equals(await readFile(zip))).toBe(true);
    expect(result.isError).toBe(false);
    expect(result.text).toMatch(/Uploaded bridge-example-1\.4\.0\.zip .* as version 1\.4\.0\. It is a draft/);
    expect(result.data.next_steps[0]).toMatch(/chrome_web_store action=publish/);
    expect(preview.text + result.text + JSON.stringify(result.data)).not.toMatch(SECRET_VALUES);

    const old = await uploadZip({ ...MANIFEST, version: "1.3.5" });
    const stale = await call(client, "chrome_web_store", { action: "upload", path: old });
    expect(stale.text).toMatch(/The package is version 1\.3\.5 and the item already has 1\.3\.5/);
  });

  it("refuses to upload a package the store would reject, before any request", async () => {
    const { client, google } = await storeSetup();
    const file = join(await mkdtemp(join(tmpdir(), "cx-")), "wrapped.zip");
    await writeFile(
      file,
      writeZip([{ name: "dist/manifest.json", data: Buffer.from(JSON.stringify(MANIFEST)) }]),
    );
    const r = await call(client, "chrome_web_store", { action: "upload", path: file });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/This package would be rejected:.*not at the root of the package/s);
    expect(google.requests).toHaveLength(0);
  });

  it("hands a slow upload to a background job with a Monitor command", async () => {
    const { client, ctx } = await storeSetup({
      [`GET /v2/${ITEM}:fetchStatus`]: { body: { ...status, lastAsyncUploadState: "IN_PROGRESS" } },
      [`POST /upload/v2/${ITEM}:upload`]: { body: { itemId: PUBLISHED_ID, uploadState: "IN_PROGRESS" } },
    });
    const { result } = await callConfirmed(client, "chrome_web_store", {
      action: "upload",
      path: await uploadZip(),
      max_wait_seconds: 1,
    });
    expect(result.data.status).toBe("running");
    expect(result.data.monitor.command).toMatch(/watch-job job_[0-9a-f]{8} --state-dir /);
    expect(result.text).toMatch(
      /Upload of bridge-example-1\.4\.0\.zip to the Chrome Web Store is still running/,
    );
    expect(ctx.jobs.get(result.data.job_id)?.meta).toMatchObject({ itemId: PUBLISHED_ID });
    ctx.jobs.cancel(result.data.job_id);
    await ctx.jobs.wait(result.data.job_id, 2000);
  });

  it("publishes only after a destructive preview that says who decides the audience", async () => {
    const { client, google } = await storeSetup({
      [`GET /v2/${ITEM}:fetchStatus`]: { body: { ...status, submittedItemRevisionStatus: undefined } },
      [`POST /v2/${ITEM}:publish`]: { body: { itemId: PUBLISHED_ID, state: "PENDING_REVIEW" } },
    });
    const args = { action: "publish", publish_type: "staged", deploy_percentage: 10 };
    const { preview, result } = await callConfirmed(client, "chrome_web_store", args);
    expect(preview.data.destructive).toBe(true);
    expect(preview.text).toMatch(/The API cannot choose who sees the item/);
    expect(preview.text).toMatch(/held as STAGED until it is published again/);
    expect(preview.text).toMatch(
      /Now — published: PUBLISHED_TO_TESTERS \(version 1\.3\.0 at 100%\); submitted: none/,
    );
    expect(preview.data.next_steps[0]).toMatch(/Explicit approval is required/);
    const sent = google.requests.find((q) => q.path.endsWith(":publish"))!;
    expect(sent.json).toEqual({ publishType: "STAGED_PUBLISH", deployInfos: [{ deployPercentage: 10 }] });
    expect(result.text).toMatch(/Submitted item .*: PENDING_REVIEW\. Review usually takes a few days/);

    // Changing an argument after the preview invalidates the token.
    const changed = await call(client, "chrome_web_store", {
      action: "publish",
      publish_type: "default",
      confirm_token: preview.data.confirm_token,
    });
    expect(changed.isError).toBe(true);
    expect(changed.text).toMatch(/Not executed: confirm_token does not match/);
    expect(google.requests.filter((q) => q.path.endsWith(":publish"))).toHaveLength(1);
  });

  it("never auto-confirms an upload or a publish under the safe policy", async () => {
    const google = fakeGoogle({ [`GET /v2/${ITEM}:fetchStatus`]: { body: status } });
    const { ctx } = await makeCtx({
      fetch: google.fetch,
      policy: parseAutoConfirm("safe"),
      env: { CWS_PUBLISHER_ID: PUBLISHER, CWS_ITEM_ID: PUBLISHED_ID, ...CWS_SECRETS },
    });
    const client = await connect(ctx);
    for (const args of [{ action: "publish" }, { action: "upload", path: await uploadZip() }]) {
      const r = await call(client, "chrome_web_store", args);
      expect(r.data.status).toBe("preview");
      expect(r.data.destructive).toBe(true);
    }
    expect(
      google.requests.filter((q) => q.method === "POST" && q.host.startsWith("chromewebstore")),
    ).toHaveLength(0);
  });

  it("explains a rejected publish with the store's own reason", async () => {
    const { client } = await storeSetup({
      [`POST /v2/${ITEM}:publish`]: {
        status: 400,
        body: {
          error: {
            code: 400,
            message: "Your publisher account is missing required information.",
            status: "FAILED_PRECONDITION",
            details: [
              { "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason: "PUBLISHER_CONDITION_NOT_MET" },
              {
                "@type": "type.googleapis.com/google.rpc.PreconditionFailure",
                violations: [
                  { type: "NO_TWO_FACTOR_AUTH", description: "Enabling 2 step verification is required." },
                ],
              },
            ],
          },
        },
      },
    });
    const { result } = await callConfirmed(client, "chrome_web_store", { action: "publish" });
    expect(result.isError).toBe(true);
    expect(result.text).toMatch(/failed \(400 PUBLISHER_CONDITION_NOT_MET\)/);
    expect(result.text).toMatch(/Hint: .*2-Step Verification/);
    expect(result.data).toMatchObject({ status: 400, reason: "PUBLISHER_CONDITION_NOT_MET" });
  });

  it("saves a profile that holds a key path or env-var names, after checking the credentials", async () => {
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const privatePem = privateKey.export({ type: "pkcs8", format: "pem" }) as string;
    const google = fakeGoogle({ [`GET /v2/${ITEM}:fetchStatus`]: { body: status } });
    const { ctx, home } = await makeCtx({
      fetch: google.fetch,
      env: { MY_CWS_SECRET: "GOCSPX-very-secret" },
    });
    const client = await connect(ctx);
    const keyPath = join(home, "service-account.json");
    await writeFile(
      keyPath,
      JSON.stringify({
        type: "service_account",
        client_email: "ci@p.iam.gserviceaccount.com",
        private_key: privatePem,
      }),
    );
    const args = {
      action: "configure",
      publisher_id: PUBLISHER,
      item_id: PUBLISHED_ID,
      service_account_key_path: keyPath,
    };
    const { preview, result } = await callConfirmed(client, "chrome_web_store", args);
    expect(preview.data.destructive).toBe(false);
    expect(preview.text).toMatch(/identifiers and the key file's path, no secret/);
    expect(result.isError).toBe(false);
    expect(result.text).toMatch(
      /Credentials work \(service account ci@p\.iam\.gserviceaccount\.com via profile "default"/,
    );
    expect(google.requests[0].form!.get("grant_type")).toBe("urn:ietf:params:oauth:grant-type:jwt-bearer");
    const saved = await readFile(ctx.config.chromeWebStorePath, "utf8");
    expect(JSON.parse(saved)).toEqual({
      defaultProfile: "default",
      profiles: { default: { publisherId: PUBLISHER, itemId: PUBLISHED_ID, serviceAccountKeyPath: keyPath } },
    });
    expect((await stat(ctx.config.chromeWebStorePath)).mode & 0o777).toBe(0o600);
    expect(saved + result.text + JSON.stringify(result.data)).not.toMatch(SECRET_VALUES);
    // The App Store Connect file is a different one and is left alone.
    expect(existsSync(ctx.config.path)).toBe(false);
    expect((await call(client, "chrome_web_store", { action: "status" })).text).toMatch(
      /Published: PUBLISHED_TO_TESTERS/,
    );

    // Saving a profile again replaces it: a leftover key path must not win over newly named variables.
    await callConfirmed(client, "chrome_web_store", {
      action: "configure",
      publisher_id: PUBLISHER,
      client_id_env: "MY_CWS_SECRET",
      client_secret_env: "MY_CWS_SECRET",
      refresh_token_env: "MY_CWS_SECRET",
    });
    expect(JSON.parse(await readFile(ctx.config.chromeWebStorePath, "utf8")).profiles.default).toEqual({
      publisherId: PUBLISHER,
      clientIdEnv: "MY_CWS_SECRET",
      clientSecretEnv: "MY_CWS_SECRET",
      refreshTokenEnv: "MY_CWS_SECRET",
    });
    expect(google.requests.at(-1)!.form!.get("grant_type")).toBe("refresh_token");

    // A secret passed where a variable name belongs is refused and not echoed.
    const leaked = await call(client, "chrome_web_store", {
      action: "configure",
      publisher_id: PUBLISHER,
      client_secret_env: "GOCSPX-very-secret",
    });
    expect(leaked.isError).toBe(true);
    expect(leaked.text).toMatch(/client_secret_env takes the NAME of an environment variable, not its value/);
    expect(leaked.text + JSON.stringify(leaked.data)).not.toMatch(/GOCSPX/);

    // Credentials that do not work are not saved.
    const bad = fakeGoogle({ "POST /token": { status: 400, body: { error: "invalid_grant" } } });
    const other = await makeCtx({ fetch: bad.fetch, env: { A: "a", B: "b", C: "c" } });
    const failed = await callConfirmed(await connect(other.ctx), "chrome_web_store", {
      action: "configure",
      publisher_id: PUBLISHER,
      client_id_env: "A",
      client_secret_env: "B",
      refresh_token_env: "C",
    });
    expect(failed.result.isError).toBe(true);
    expect(failed.result.text).toMatch(/Google OAuth token request failed \(400\): invalid_grant/);
    expect(existsSync(other.ctx.config.chromeWebStorePath)).toBe(false);
  });
});
