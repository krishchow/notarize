import { generateKeyPairSync } from "node:crypto";
import { mkdir, mkdtemp, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decodeJwt, decodeProtectedHeader, importSPKI, jwtVerify } from "jose";
import { describe, expect, it } from "vitest";
import { analyzeExtension, referencedFiles } from "../src/chrome/analyze";
import { buildCrx3, isCrx, parseCrx, WEB_STORE_PUBLISHER_KEY_ID } from "../src/chrome/crx";
import {
  extensionIdFromPublicKeyDer,
  generateExtensionKey,
  manifestKeyFromDer,
  publicKeyDerFromManifestKey,
  publicKeyDerFromPem,
} from "../src/chrome/extension-id";
import { loadExtensionSource, stripJsonComments } from "../src/chrome/source";
import {
  ChromeWebStoreApiError,
  ChromeWebStoreClient,
  CWS_SCOPE,
  cwsErrorDetail,
  GOOGLE_TOKEN_URL,
  GoogleTokenProvider,
} from "../src/chrome/webstore";
import { readZip, writeZip } from "../src/chrome/zip";
import { FAKE_GOOGLE_ACCESS_TOKEN, fakeGoogle } from "./helpers";

// The public key of a published extension (React Developer Tools) and the ID the store lists it under.
const PUBLISHED_KEY =
  "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA39Lr82J1eer+RvXeQG6HYHb2A6xU/83bcIyOcu+Wu2vYO/jbBvlD3m/xqrU4xSXJ/uAC1XY/YtlRs2X2RE1XiYMMlnqw27QdI5tVcSnKedmTFNAsnSaQ/OZT5tzH3HntLDfrFof5BC5RmFuie+kQKGTh673JW0ZdKTUsW406Fckagl9WpPL+qp3Gah3Jw02zxfQX9yUd5gJHYvv8T31DO9+HsI8lPeEjanURY59rRUfg3JKy1aPfts6eISy9kpHC+LrRSHU2Zp5AuUkOh8qEg6DoHFwBNYX20bdd6ekj0OZiIz/9xj9ceNhAr85QYB0641Tzhs3Tg96k56VNwjdN2QIDAQAB";
const PUBLISHED_ID = "fmkadmapgofadopljbjfkapdkoienihi";

// A zip written by Python's zipfile (deflated entries, a directory entry and a stored entry).
const PYTHON_ZIP =
  "UEsDBBQAAAAIAO0Rml1Z0liINAAAADkAAAANAAAAbWFuaWZlc3QuanNvbqtWyk3My0xLLS6JL0stKs7Mz1OyMtZRykvMTVWyUnLLrCgpLUpV0lGCSyoZ6hnpGSvVAgBQSwMEFAAAAAgA7RGaXQAAAAACAAAAAAAAAAYAAABpY29ucy8DAFBLAwQUAAAACADtEZpdZGuXtSEAAABwAwAACgAAAHNyYy9hcHAuanNLzs8rzs9J1cvJT9dQz0jNyclX17TmSh4VHRUdFaWBKABQSwMEFAAAAAAAAAAhAAv5Q1YGAAAABgAAAAoAAABzdG9yZWQudHh0c3RvcmVkUEsBAhQDFAAAAAgA7RGaXVnSWIg0AAAAOQAAAA0AAAAAAAAAAAAAAIABAAAAAG1hbmlmZXN0Lmpzb25QSwECFAMUAAAACADtEZpdAAAAAAIAAAAAAAAABgAAAAAAAAAAABAA/UFfAAAAaWNvbnMvUEsBAhQDFAAAAAgA7RGaXWRrl7UhAAAAcAMAAAoAAAAAAAAAAAAAAIABhQAAAHNyYy9hcHAuanNQSwECFAMUAAAAAAAAACEAC/lDVgYAAAAGAAAACgAAAAAAAAAAAAAAgAHOAAAAc3RvcmVkLnR4dFBLBQYAAAAABAAEAN8AAAD8AAAAAAA=";

const MANIFEST = { manifest_version: 3, name: "Example", version: "1.0.0", description: "An example." };

async function makeExtension(files: Record<string, string | Uint8Array> = {}, manifest: object = MANIFEST) {
  const dir = join(await mkdtemp(join(tmpdir(), "ext-")), "dist");
  const all = { "manifest.json": JSON.stringify(manifest), ...files };
  for (const [name, data] of Object.entries(all)) {
    await mkdir(join(dir, name, ".."), { recursive: true });
    await writeFile(join(dir, name), data);
  }
  return dir;
}

const messages = (r: { findings: { severity: string; message: string }[] }, severity?: string) =>
  r.findings
    .filter((f) => !severity || f.severity === severity)
    .map((f) => f.message)
    .join("\n");

describe("extension IDs and keys", () => {
  it("derives the ID the Chrome Web Store shows for a published extension's key", () => {
    const der = publicKeyDerFromManifestKey(PUBLISHED_KEY);
    expect(extensionIdFromPublicKeyDer(der)).toBe(PUBLISHED_ID);
    expect(manifestKeyFromDer(der)).toBe(PUBLISHED_KEY);
    // The dashboard shows the key as PEM; pasting it with its armour and line breaks is the same key.
    const pem = `-----BEGIN PUBLIC KEY-----\n${PUBLISHED_KEY.match(/.{1,64}/g)!.join("\n")}\n-----END PUBLIC KEY-----`;
    expect(extensionIdFromPublicKeyDer(publicKeyDerFromManifestKey(pem))).toBe(PUBLISHED_ID);
    expect(extensionIdFromPublicKeyDer(publicKeyDerFromPem(pem))).toBe(PUBLISHED_ID);
  });

  it("rejects a key that is not a public key", () => {
    expect(() => publicKeyDerFromManifestKey("not base64!")).toThrow(/Chrome extension key: .*not base64/);
    expect(() => publicKeyDerFromManifestKey("aGVsbG8=")).toThrow(/Chrome extension key: .*DER public key/);
    expect(() => publicKeyDerFromPem("-----BEGIN PRIVATE KEY-----\nxx\n-----END PRIVATE KEY-----")).toThrow(
      /Chrome extension key:/,
    );
  });

  it("generates a key whose private PEM gives the same ID as its public half", () => {
    const { privateKeyPem, publicKeyDer } = generateExtensionKey();
    expect(privateKeyPem).toMatch(/^-----BEGIN PRIVATE KEY-----/);
    const id = extensionIdFromPublicKeyDer(publicKeyDer);
    expect(id).toMatch(/^[a-p]{32}$/);
    expect(extensionIdFromPublicKeyDer(publicKeyDerFromPem(privateKeyPem))).toBe(id);
  });
});

describe("zip", () => {
  it("reads an archive written by another implementation", () => {
    const entries = readZip(Buffer.from(PYTHON_ZIP, "base64"));
    expect(entries.map((e) => e.name)).toEqual(["manifest.json", "icons/", "src/app.js", "stored.txt"]);
    expect(entries[1].isDirectory).toBe(true);
    expect(JSON.parse(entries[0].data().toString()).version).toBe("1.2.3");
    expect(entries[2].data().toString()).toBe("console.log('hello');\n".repeat(40));
    expect(entries[3].data().toString()).toBe("stored");
  });

  it("writes an archive it can read back, byte-for-byte the same each time", () => {
    const inputs = [
      { name: "manifest.json", data: Buffer.from('{"a":1}') },
      { name: "a/big.js", data: Buffer.from("x".repeat(10000)) },
      { name: "ünï.txt", data: Buffer.alloc(0) },
    ];
    const zip = writeZip(inputs);
    expect(writeZip([...inputs].reverse()).equals(zip)).toBe(true);
    const back = readZip(zip);
    expect(back.map((e) => e.name)).toEqual(["a/big.js", "manifest.json", "ünï.txt"]);
    expect(back[0].data().length).toBe(10000);
    expect(zip.length).toBeLessThan(1000);
    expect(() => back[0].data(100)).toThrow(/larger than 100 bytes/);
  });

  it("rejects inconsistent stored entry sizes", () => {
    const zip = writeZip([{ name: "a", data: Buffer.from("abc") }]);
    const offset = zip.readUInt32LE(zip.length - 6);
    expect(zip.readUInt16LE(offset + 10)).toBe(0);
    zip.writeUInt32LE(1, offset + 24);
    expect(() => readZip(zip)[0].data(1)).toThrow(/inconsistent size/);
  });

  it("refuses something that is not a zip", () => {
    expect(() => readZip(Buffer.from("hello world, definitely not an archive"))).toThrow(
      /Chrome extension package: not a readable zip archive/,
    );
  });
});

describe("CRX3", () => {
  const zip = writeZip([{ name: "manifest.json", data: Buffer.from(JSON.stringify(MANIFEST)) }]);

  it("signs a zip so that the signature verifies and the ID is the key's", () => {
    const { privateKeyPem, publicKeyDer } = generateExtensionKey();
    const { crx, extensionId } = buildCrx3(zip, privateKeyPem);
    expect(isCrx(crx)).toBe(true);
    expect(crx.readUInt32LE(4)).toBe(3);
    expect(extensionId).toBe(extensionIdFromPublicKeyDer(publicKeyDer));
    const info = parseCrx(crx);
    expect(info.extensionId).toBe(extensionId);
    expect(info.proofs).toHaveLength(1);
    expect(info.proofs[0]).toMatchObject({ algorithm: "rsa", isExtensionKey: true, signatureValid: true });
    expect(info.hasWebStoreProof).toBe(false);
    expect(info.proofs[0].keyId).not.toBe(WEB_STORE_PUBLISHER_KEY_ID);
    expect(info.zip.equals(zip)).toBe(true);
  });

  it("notices a package changed after signing", () => {
    const { crx } = buildCrx3(zip, generateExtensionKey().privateKeyPem);
    const tampered = Buffer.from(crx);
    tampered[tampered.length - 30] ^= 0xff;
    expect(parseCrx(tampered).proofs[0].signatureValid).toBe(false);
  });

  it("only signs with an unencrypted RSA key", () => {
    const ec = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({
      type: "pkcs8",
      format: "pem",
    }) as string;
    expect(() => buildCrx3(zip, ec)).toThrow(/Chrome extension key: .*RSA key, and this one is ec/);
    expect(() => buildCrx3(zip, "nonsense")).toThrow(/Chrome extension key: .*no readable private key/);
  });

  it("rejects a file without the Cr24 magic and reads a CRX2 header for its ID", () => {
    expect(() => parseCrx(zip)).toThrow(/Chrome extension package: not a readable CRX file/);
    const der = publicKeyDerFromManifestKey(PUBLISHED_KEY);
    const head = Buffer.alloc(16);
    head.write("Cr24", 0, "latin1");
    head.writeUInt32LE(2, 4);
    head.writeUInt32LE(der.length, 8);
    head.writeUInt32LE(4, 12);
    const info = parseCrx(Buffer.concat([head, der, Buffer.from("sig!"), zip]));
    expect(info).toMatchObject({ version: 2, extensionId: PUBLISHED_ID });
    expect(info.zip.equals(zip)).toBe(true);
  });
});

describe("extension analysis", () => {
  it("rejects symlinks to files or directories outside the root", async () => {
    const other = await makeExtension();
    for (const target of [other, join(other, "manifest.json")]) {
      const dir = await makeExtension();
      await symlink(target, join(dir, "linked"));
      await expect(loadExtensionSource(dir)).rejects.toThrow(/links outside/);
    }
  });

  it("requires a nonzero version component and respects explicit script-src", async () => {
    for (const version of ["0", "0.0.0.0", "0.1"]) {
      const dir = await makeExtension(
        {},
        {
          ...MANIFEST,
          version,
          content_security_policy: {
            extension_pages: "default-src https://example.org; script-src 'self'; object-src 'self'",
          },
        },
      );
      const errors = messages(await analyzeExtension(await loadExtensionSource(dir)), "error");
      expect(errors).not.toContain("insecure CSP");
      expect(errors.includes("nonzero")).toBe(version !== "0.1");
    }
    const dir = await makeExtension(
      {},
      {
        ...MANIFEST,
        content_security_policy: { extension_pages: "default-src 'self'; script-src 'unsafe-eval'" },
      },
    );
    expect(messages(await analyzeExtension(await loadExtensionSource(dir)), "error")).toContain(
      "insecure CSP",
    );
  });

  it("reads a clean Manifest V3 folder and says the ID is not pinned", async () => {
    const dir = await makeExtension(
      { "sw.js": "self.addEventListener('install', () => {});", "icon128.png": "png" },
      {
        ...MANIFEST,
        background: { service_worker: "sw.js" },
        icons: { "128": "icon128.png" },
        permissions: ["storage"],
      },
    );
    const report = await analyzeExtension(await loadExtensionSource(dir));
    expect(report).toMatchObject({
      kind: "directory",
      name: "Example",
      version: "1.0.0",
      manifestVersion: 3,
      permissions: ["storage"],
      hasKey: false,
      fileCount: 3,
    });
    expect(report.extensionId).toBeUndefined();
    expect(messages(report, "error")).toBe("");
    expect(messages(report, "warning")).toBe("");
    expect(messages(report)).toMatch(/No key in manifest\.json/);
  });

  it("derives the ID from a manifest key and flags the key and update_url for a Web Store upload", async () => {
    const dir = await makeExtension(
      {},
      { ...MANIFEST, key: PUBLISHED_KEY, update_url: "https://example.com/updates.xml" },
    );
    const src = await loadExtensionSource(dir);
    const unpacked = await analyzeExtension(src, "unpacked");
    expect(unpacked).toMatchObject({
      hasKey: true,
      extensionId: PUBLISHED_ID,
      extensionIdSource: "manifest key",
    });
    expect(messages(unpacked, "warning")).not.toMatch(/has a key|update_url/);
    const store = await analyzeExtension(src, "web-store");
    expect(messages(store, "warning")).toMatch(/manifest\.json has a key \(ID fmkadmap/);
    expect(messages(store, "warning")).toMatch(/update_url points at https:\/\/example\.com/);
    expect(messages(store, "error")).toMatch(/No icons/);
  });

  it("flags Manifest V2, broad hosts, debugger, remote code, missing files and bad versions", async () => {
    const dir = await makeExtension(
      {
        "popup.html": '<script src="https://cdn.example.com/lib.js"></script>',
        "sw.js": 'importScripts("https://cdn.example.com/a.js");',
        "_metadata/verified_contents.json": "{}",
        ".env": "TOKEN=1",
        "sw.js.map": "{}",
      },
      {
        manifest_version: 3,
        name: "Example",
        version: "1.0.0-beta",
        permissions: ["debugger", "tabs", "cookies"],
        host_permissions: ["<all_urls>"],
        content_scripts: [{ matches: ["https://*/*"], js: ["content.js"] }],
        background: { service_worker: "sw.js" },
        action: { default_popup: "popup.html" },
        content_security_policy: {
          extension_pages: "script-src 'self' https://cdn.example.com; object-src 'self'",
        },
        default_locale: "en",
      },
    );
    const report = await analyzeExtension(await loadExtensionSource(dir), "web-store");
    const errors = messages(report, "error");
    const warnings = messages(report, "warning");
    expect(errors).toMatch(/version "1\.0\.0-beta" is not valid/);
    expect(errors).toMatch(/content_scripts\[0\]\.js names content\.js, which is not in the package/);
    expect(errors).toMatch(/content_security_policy .*remote or eval'd script/);
    expect(errors).toMatch(/default_locale is "en" but _locales\/en\/messages\.json is missing/);
    expect(errors).toMatch(/Top-level names starting with "_" \(_metadata\)/);
    expect(errors).toMatch(/No description/);
    expect(warnings).toMatch(/Broad host access \(<all_urls>, https:\/\/\*\/\*\)/);
    expect(warnings).toMatch(/Requests `debugger`/);
    expect(warnings).toMatch(/Possible remotely hosted code in popup\.html, sw\.js/);
    expect(messages(report, "info")).toMatch(/Requests tabs, cookies/);
    expect(messages(report, "info")).toMatch(/1 dotfile\(s\) in the folder \(\.env\)/);
    expect(messages(report, "info")).toMatch(/1 source map\(s\)/);

    const v2 = await analyzeExtension(
      await loadExtensionSource(await makeExtension({}, { ...MANIFEST, manifest_version: 2 })),
    );
    expect(messages(v2, "error")).toMatch(/Manifest V2: Chrome 139 and later do not run/);
  });

  it("explains a missing, nested or unparsable manifest in Chrome's words", async () => {
    const empty = join(await mkdtemp(join(tmpdir(), "ext-")), "empty");
    await mkdir(empty);
    const none = await analyzeExtension(await loadExtensionSource(empty));
    expect(messages(none, "error")).toMatch(/Manifest file is missing or unreadable/);

    const wrapped = join(await mkdtemp(join(tmpdir(), "ext-")), "wrapped.zip");
    await writeFile(
      wrapped,
      writeZip([{ name: "dist/manifest.json", data: Buffer.from(JSON.stringify(MANIFEST)) }]),
    );
    const nested = await analyzeExtension(await loadExtensionSource(wrapped), "web-store");
    expect(messages(nested, "error")).toMatch(
      /not at the root of the package \(found dist\/manifest\.json\)/,
    );

    const broken = await analyzeExtension(
      await loadExtensionSource(await makeExtension({ "manifest.json": '{"name": "x",}' })),
    );
    expect(messages(broken, "error")).toMatch(/Manifest is not valid JSON/);
  });

  it("accepts comments in manifest.json, as Chrome does", async () => {
    expect(stripJsonComments('{"a": "//not a comment", /* gone */ "b": 1 // gone\n}')).toBe(
      '{"a": "//not a comment",  "b": 1 \n}',
    );
    const dir = await makeExtension({
      "manifest.json": `{\n  // the name\n  "manifest_version": 3, "name": "Commented", "version": "2.0"\n}`,
    });
    const report = await analyzeExtension(await loadExtensionSource(dir));
    expect(report.name).toBe("Commented");
    expect(messages(report, "info")).toMatch(/contains comments/);
  });

  it("says a self-signed CRX does not install on macOS, and warns about dotfiles in a package", async () => {
    const { privateKeyPem } = generateExtensionKey();
    const zip = writeZip([
      { name: "manifest.json", data: Buffer.from(JSON.stringify(MANIFEST)) },
      { name: ".env", data: Buffer.from("SECRET=1") },
    ]);
    const { crx, extensionId } = buildCrx3(zip, privateKeyPem);
    const file = join(await mkdtemp(join(tmpdir(), "ext-")), "example.crx");
    await writeFile(file, crx);
    const report = await analyzeExtension(await loadExtensionSource(file));
    expect(report).toMatchObject({
      kind: "crx",
      extensionId,
      extensionIdSource: "crx signature",
      crx: { version: 3, hasWebStoreProof: false },
    });
    expect(messages(report, "warning")).toMatch(/Self-signed CRX .*CRX_REQUIRED_PROOF_MISSING/);
    expect(messages(report, "warning")).toMatch(/The package contains 1 dotfile\(s\) \(\.env\)/);
    expect(JSON.stringify(report)).not.toContain("PRIVATE KEY");
  });

  it("follows symlinks, and blocks only on files Chrome checks when it loads the extension", async () => {
    const dir = await makeExtension(
      { "real/sw.js": "//" },
      {
        ...MANIFEST,
        background: { service_worker: "./linked//sw.js" },
        action: { default_popup: "popup.html" },
        icons: { "128": "icon.png" },
      },
    );
    await symlink(join(dir, "real"), join(dir, "linked"));
    const report = await analyzeExtension(await loadExtensionSource(dir), "unpacked");
    expect(messages(report, "error")).toBe(
      "icons names icon.png, which is not in the package (Chrome: Could not load …).",
    );
    expect(messages(report, "warning")).toBe(
      "action.default_popup names popup.html, which is not in the package; that page will not open.",
    );
    expect(report.fileCount).toBe(3);
  });

  it("lists the files a manifest names", () => {
    expect(
      referencedFiles({
        background: { service_worker: "/sw.js" },
        action: { default_popup: "popup.html?x=1", default_icon: { "16": "i16.png" } },
        icons: { "128": "i128.png" },
        options_ui: { page: "options.html#top" },
        content_scripts: [{ js: ["a.js"], css: ["a.css"] }],
        devtools_page: "https://example.com/not-a-file.html",
      }).map((r) => r.file),
    ).toEqual(["sw.js", "popup.html", "i16.png", "i128.png", "options.html", "a.js", "a.css"]);
  });
});

describe("Chrome Web Store client", () => {
  it("exchanges a refresh token and caches the access token", async () => {
    const google = fakeGoogle();
    let now = 1_800_000_000_000;
    const tokens = new GoogleTokenProvider(
      { kind: "refresh-token", clientId: "cid", clientSecret: "shh-secret", refreshToken: "1//refresh" },
      google.fetch,
      () => now,
    );
    expect(await tokens.token()).toBe(FAKE_GOOGLE_ACCESS_TOKEN);
    expect(await tokens.token()).toBe(FAKE_GOOGLE_ACCESS_TOKEN);
    expect(google.requests).toHaveLength(1);
    expect(google.requests[0]).toMatchObject({
      method: "POST",
      host: "oauth2.googleapis.com",
      path: "/token",
    });
    expect(Object.fromEntries(google.requests[0].form!)).toEqual({
      grant_type: "refresh_token",
      client_id: "cid",
      client_secret: "shh-secret",
      refresh_token: "1//refresh",
    });
    now += 3600_000;
    await tokens.token();
    expect(google.requests).toHaveLength(2);
  });

  it("signs a service-account assertion Google's token endpoint can verify", async () => {
    const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const google = fakeGoogle();
    const tokens = new GoogleTokenProvider(
      {
        kind: "service-account",
        clientEmail: "ci@project.iam.gserviceaccount.com",
        privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }) as string,
      },
      google.fetch,
      () => 1_800_000_000_000,
    );
    expect(await tokens.token()).toBe(FAKE_GOOGLE_ACCESS_TOKEN);
    const form = google.requests[0].form!;
    expect(form.get("grant_type")).toBe("urn:ietf:params:oauth:grant-type:jwt-bearer");
    const assertion = form.get("assertion")!;
    expect(decodeProtectedHeader(assertion)).toMatchObject({ alg: "RS256", typ: "JWT" });
    expect(decodeJwt(assertion)).toEqual({
      iss: "ci@project.iam.gserviceaccount.com",
      scope: CWS_SCOPE,
      aud: GOOGLE_TOKEN_URL,
      iat: 1_800_000_000,
      exp: 1_800_003_600,
    });
    const spki = await importSPKI(publicKey.export({ type: "spki", format: "pem" }) as string, "RS256");
    await jwtVerify(assertion, spki, { currentDate: new Date(1_800_000_000_000) });
  });

  it("explains a refused token without echoing a credential", async () => {
    const google = fakeGoogle({
      "POST /token": {
        status: 400,
        body: { error: "invalid_grant", error_description: "Token has been expired or revoked." },
      },
    });
    const tokens = new GoogleTokenProvider(
      { kind: "refresh-token", clientId: "cid", clientSecret: "shh-secret", refreshToken: "1//refresh" },
      google.fetch,
    );
    const err = await tokens.token().catch((e) => e);
    expect(err.message).toBe(
      "Google OAuth token request failed (400): invalid_grant: Token has been expired or revoked.",
    );
    expect(err.details.hint).toMatch(/Testing issues refresh tokens that expire after 7 days/);
    expect(JSON.stringify([err.message, err.details])).not.toMatch(/shh-secret|1\/\/refresh/);
  });

  it("calls the v2 endpoints with a bearer token and the documented bodies", async () => {
    const google = fakeGoogle({
      "GET /v2/publishers/pub-1/items/abc:fetchStatus": {
        body: { itemId: "abc", lastAsyncUploadState: "SUCCEEDED" },
      },
      "POST /upload/v2/publishers/pub-1/items/abc:upload": {
        body: { uploadState: "SUCCEEDED", crxVersion: "1.2.3" },
      },
      "POST /v2/publishers/pub-1/items/abc:publish": { body: { state: "PENDING_REVIEW" } },
    });
    const client = new ChromeWebStoreClient({
      tokens: { token: async () => "tok" },
      publisherId: "pub-1",
      fetch: google.fetch,
    });
    expect((await client.fetchStatus("abc")).lastAsyncUploadState).toBe("SUCCEEDED");
    expect((await client.upload("abc", Buffer.from("zipbytes"))).crxVersion).toBe("1.2.3");
    await client.upload("abc", Buffer.from("crxbytes"), "ext.crx");
    expect((await client.publish("abc", { publishType: "STAGED_PUBLISH", skipReview: true })).state).toBe(
      "PENDING_REVIEW",
    );
    const [status, zipUp, crxUp, publish] = google.requests;
    expect(status).toMatchObject({
      host: "chromewebstore.googleapis.com",
      headers: { authorization: "Bearer tok" },
    });
    expect(Buffer.from(zipUp.bytes!).toString()).toBe("zipbytes");
    expect(zipUp.headers).not.toHaveProperty("x-goog-upload-protocol");
    expect(crxUp.headers).toMatchObject({
      "x-goog-upload-protocol": "raw",
      "x-goog-upload-file-name": "ext.crx",
    });
    expect(publish.json).toEqual({ publishType: "STAGED_PUBLISH", skipReview: true });
  });

  it("turns the documented error bodies into explained failures", async () => {
    // The two examples in Google's v1 → v2 migration guide.
    const invalidPackage = {
      error: {
        code: 400,
        message: "The uploaded package was invalid. Check the additional details for more information.",
        status: "INVALID_ARGUMENT",
        details: [
          {
            "@type": "type.googleapis.com/google.rpc.ErrorInfo",
            reason: "INVALID_PACKAGE",
            domain: "chromewebstore.googleapis.com",
            metadata: {},
          },
          {
            "@type": "type.googleapis.com/google.rpc.BadRequest",
            fieldViolations: [
              {
                field: "media",
                description: "Could not parse manifest.json file from uploaded zip archive.",
                reason: "PKG_MANIFEST_PARSE_ERROR",
              },
            ],
          },
        ],
      },
    };
    const noTwoFactor = {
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
          {
            "@type": "type.googleapis.com/google.rpc.Help",
            links: [
              {
                description: "Edit Publisher Link",
                url: "https://chrome.google.com/webstore/devconsole/p/settings",
              },
            ],
          },
        ],
      },
    };
    expect(cwsErrorDetail(noTwoFactor)).toMatchObject({
      reason: "PUBLISHER_CONDITION_NOT_MET",
      violations: [{ type: "NO_TWO_FACTOR_AUTH" }],
      links: [{ description: "Edit Publisher Link" }],
    });
    const google = fakeGoogle({
      "POST /upload/v2/publishers/pub-1/items/abc:upload": { status: 400, body: invalidPackage },
      "POST /v2/publishers/pub-1/items/abc:publish": { status: 400, body: noTwoFactor },
      "GET /v2/publishers/pub-1/items/abc:fetchStatus": { status: 503, body: { error: { message: "down" } } },
    });
    const client = new ChromeWebStoreClient({
      tokens: { token: async () => "tok" },
      publisherId: "pub-1",
      fetch: google.fetch,
      sleep: async () => {},
    });
    const upload = await client.upload("abc", Buffer.from("x")).catch((e) => e);
    expect(upload).toBeInstanceOf(ChromeWebStoreApiError);
    expect(upload.message).toMatch(/failed \(400 INVALID_PACKAGE\): The uploaded package was invalid/);
    expect(upload.message).toMatch(/PKG_MANIFEST_PARSE_ERROR: Could not parse manifest\.json/);
    expect(upload.details.hint).toMatch(/chrome_extension_inspect target=web-store/);
    const publish = await client.publish("abc", {}).catch((e) => e);
    expect(publish.details.hint).toMatch(/2-Step Verification/);
    // A failing read is retried; a failing write never is.
    const before = google.requests.length;
    await expect(client.fetchStatus("abc")).rejects.toThrow(/failed \(503\)/);
    expect(google.requests.length - before).toBe(3);
    expect(google.requests.filter((r) => r.path.endsWith(":upload"))).toHaveLength(1);
  });
});
