import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { pack } from "tar-stream";
import { expect, it, vi } from "vitest";
import { parse as parseYaml, stringify as toYaml } from "yaml";
import { writeZip } from "../src/chrome/zip";
import { SpawnRunner } from "../src/core/exec";
import { snapshot } from "../src/distribution/artifacts";
import { digest } from "../src/distribution/manifest";
import { isolated } from "../src/distribution/run";
import { release } from "../src/distribution/state";
import { lookup } from "../src/distribution/verification";
import { generate, type Target, validate } from "../src/distribution/workflows";
import { call, callConfirmed, connect, jsonResponse, makeCtx } from "./helpers";

async function tar(files: Record<string, string>) {
  const stream = pack();
  for (const [name, data] of Object.entries(files)) stream.entry({ name }, data);
  stream.finalize();
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(chunk as Buffer);
  return gzipSync(Buffer.concat(chunks));
}
const npmDoc = { name: "sample", version: "1.0.0", license: "MIT", main: "index.js" };
const sid = "01234567-1234-4123-9123-012345678901";
const token = "npm_fakecredential";
async function fixture() {
  let published = false;
  const fetch = vi.fn(async (input: any) => {
    if (!published) return jsonResponse(404, {});
    if (String(input).endsWith(".tgz")) return new Response(new Uint8Array(bytes));
    return jsonResponse(200, { ...npmDoc, dist: { tarball: "https://registry.npmjs.org/sample.tgz" } });
  });
  const env = { NPM_TOKEN: token, OTHER_SECRET: "unrelated" };
  const { ctx, home, runner } = await makeCtx({ fetch, env });
  const bytes = await tar({
    "package/package.json": JSON.stringify(npmDoc),
    "package/index.js": "export {}",
  });
  const path = join(home, "sample.tgz");
  writeFileSync(path, bytes);
  runner
    .on("npm", ["whoami"], { stdout: '"alice"' })
    .on("npm", ["stage", "list"], { stdout: "[]" })
    .on("npm", ["stage", "publish"], { stdout: JSON.stringify({ stageId: sid }) })
    .on("npm", ["stage", "view"], {
      stdout: JSON.stringify({ id: sid, packageName: "sample", version: "1.0.0", tag: "latest" }),
    })
    .on("npm", ["stage", "download"], (_c, _a, o) => {
      writeFileSync(join(o.cwd!, "sample-1.0.0-" + sid + ".tgz"), bytes);
      return { stdout: "{}" };
    })
    .on("npm", ["stage", "approve"], () => {
      published = true;
      return {};
    });
  const args = { path: home, name: "sample", artifacts: [path] };
  return { ctx, home, runner, client: await connect(ctx), args, path, env, fetch, bytes };
}
it("finds workspaces and Python metadata without running project code", async () => {
  const { client, home, runner } = await fixture();
  writeFileSync(
    join(home, "package.json"),
    JSON.stringify({
      ...npmDoc,
      workspaces: ["packages/*"],
      exports: "../bad",
      scripts: { prepare: "exit 1" },
    }),
  );
  mkdirSync(join(home, "py"));
  writeFileSync(
    join(home, "py/pyproject.toml"),
    '[build-system]\nbuild-backend="hatchling.build"\n[project]\nname="sample"\nversion="1.0.0"\n[project.scripts]\nexample="demo:run"',
  );
  const result = await call(client, "package_inspect", { path: home });
  expect(result.data.projects).toMatchObject([
    {
      issues: expect.arrayContaining(["Invalid exports", "Missing output index.js"]),
      workspaces: ["packages/*"],
    },
    { build: ["hatchling.build"], entries: ["example"] },
  ]);
  expect(runner.calls).toHaveLength(0);
});
it("reports secrets by path and rejects corrupt and escaping archives", async () => {
  const { path } = await fixture();
  writeFileSync(
    path,
    await tar({ "package/package.json": JSON.stringify(npmDoc), "package/.env": "DO_NOT_PRINT" }),
  );
  const { manifest } = await snapshot(path);
  expect(manifest.issues).toContain("Sensitive file present: .env");
  expect(JSON.stringify(manifest)).not.toContain("DO_NOT_PRINT");
  writeFileSync(path, await tar({ "package/../x": "x" }));
  await expect(snapshot(path)).rejects.toThrow("Unsafe");
  writeFileSync(path, "bad");
  await expect(snapshot(path)).rejects.toThrow("Malformed");
});
it.each([
  [".npmrc", "@org:registry=https://private.invalid", "npm"],
  ["package.json", '{"publishConfig":{"registry":"https://private.invalid"}}', "npm"],
  [".yarnrc.yml", "npmRegistryServer: https://private.invalid", "npm"],
  ["pyproject.toml", "[[tool.uv.index]]\nurl='https://private.invalid'", "pypi"],
  ["pyproject.toml", "[[tool.uv.index]]\nurl='https://private.invalid'\nexplicit=true", "pypi"],
  ["uv.toml", "publish-url = 'https://upload.pypi.org/legacy/'", "testpypi"],
  [".yarnrc.yml", "npmPublishRegistry: https://private.invalid", "npm"],
  [".yarnrc.yml", "npmScopes:\n  org:\n    npmPublishRegistry: https://private.invalid", "npm"],
  [".pypirc", "[pypi]\nrepository = https://test.pypi.org/legacy/", "pypi"],
  [".pypirc", "[internal]\nrepository: https://private.invalid/legacy/", "testpypi"],
  ["pip.conf", "[global]\nextra-index-url=https://private.invalid", "pypi"],
  ["env", "https://private.invalid", "pypi"],
])("blocks %s before public requests", async (file, config, id) => {
  const fetch = vi.fn();
  const { ctx, home, runner } = await makeCtx({
    fetch,
    env: file === "env" ? { PIP_INDEX_URL: config } : {},
  });
  if (file !== "env") writeFileSync(join(home, file), config);
  const r = await call(await connect(ctx), id === "npm" ? "npm_registry" : "pypi_registry", {
    action: "availability",
    path: home,
    name: id === "npm" ? "@org/secret" : "secret",
    ...(id === "npm" ? {} : { destination: id }),
  });
  expect(r.text).toContain("Registry conflict");
  expect(fetch).not.toHaveBeenCalled();
  expect(runner.calls).toHaveLength(0);
});
it("persists npm stage across connections, checks staged bytes and verifies approval", async () => {
  const { ctx, client, args, runner } = await fixture();
  const { result, preview } = await callConfirmed(client, "npm_registry", { ...args, action: "stage" });
  expect(preview.text).toContain("public placeholder");
  expect(result.data.stage_id).toBe(sid);
  const second = await connect(ctx);
  expect(
    (await call(second, "npm_registry", { ...args, action: "stage_status", version: "1.0.0" })).data.stages[0]
      .id,
  ).toBe(sid);
  const approval = await callConfirmed(second, "npm_registry", { ...args, action: "approve" });
  expect(approval.result.data.status).toBe("published");
  expect(approval.result.text).not.toContain(token);
  for (const c of runner.calls) {
    expect(c.opts.replaceEnv).toBe(true);
    expect(c.opts.env?.OTHER_SECRET).toBeUndefined();
    expect(c.opts.secrets).toContain(token);
    expect(c.opts.logName).toBeUndefined();
  }
});
it("invalidates confirmation on artifact or token substitution", async () => {
  const { client, args, path, runner, env } = await fixture();
  const input = { ...args, action: "publish" };
  const first = await call(client, "npm_registry", input);
  env.NPM_TOKEN = "npm_changed";
  const again = await call(client, "npm_registry", { ...input, confirm_token: first.data.confirm_token });
  expect(again.isError).toBe(true);
  writeFileSync(
    path,
    await tar({ "package/package.json": JSON.stringify(npmDoc), "package/index.js": "changed" }),
  );
  const invalid = await call(client, "npm_registry", { ...input, confirm_token: again.data.confirm_token });
  expect(invalid.isError).toBe(true);
  expect(runner.calls.some((c) => c.args[0] === "publish")).toBe(false);
});
it("handles auth handoff and expired sessions without transcripts", async () => {
  const env: NodeJS.ProcessEnv = {};
  const { ctx, home, runner } = await makeCtx({ env });
  const client = await connect(ctx),
    args = { path: home, name: "demo", action: "auth_status" };
  expect((await call(client, "npm_registry", args)).data.status).toBe("awaiting_auth");
  env.NPM_TOKEN = token;
  runner.on("npm", ["whoami"], { code: 1, stderr: "https://private.invalid/" + token });
  const r = await call(client, "npm_registry", args);
  expect(r.text).toContain("expired");
  expect(r.text).not.toMatch(/private.invalid|npm_fakecredential/);
});
it("distinguishes missing propagation, checksum mismatch and unsafe downloads", async () => {
  const { ctx, client, args, fetch } = await fixture();
  release(ctx, "npm", "sample", "1.0.0").save("publishing", []);
  const check = () => call(client, "npm_registry", { ...args, action: "verify" });
  expect((await check()).data.propagation_pending).toBe(true);
  fetch
    .mockResolvedValueOnce(
      jsonResponse(200, { ...npmDoc, dist: { tarball: "https://registry.npmjs.org/download" } }),
    )
    .mockResolvedValueOnce(new Response("changed"));
  expect((await check()).data.status).toBe("mismatch");
  fetch.mockResolvedValueOnce(
    jsonResponse(200, { ...npmDoc, dist: { tarball: "https://other.invalid/download" } }),
  );
  expect((await check()).text).toContain("Untrusted");
  expect(fetch).toHaveBeenCalledTimes(4);
});
it("uploads only missing Python files after partial publication", async () => {
  const metadata = "Name: sample\nVersion: 1.0.0\n\n";
  const wheel = writeZip([{ name: "sample-1.0.0.dist-info/METADATA", data: Buffer.from(metadata) }]);
  const source = await tar({ "sample-1.0.0/PKG-INFO": metadata });
  const names = ["sample-1.0.0-py3-none-any.whl", "sample-1.0.0.tar.gz"];
  let uploaded = false;
  const { ctx, home, runner } = await makeCtx({
    env: { PYPI_TOKEN: "pypi-example" },
    fetch: async (input) => {
      if (String(input).includes("files.pythonhosted.org"))
        return new Response(new Uint8Array(String(input).endsWith("whl") ? wheel : source));
      return jsonResponse(200, {
        info: npmDoc,
        urls: names
          .slice(0, uploaded ? 2 : 1)
          .map((filename) => ({ filename, url: "https://files.pythonhosted.org/" + filename })),
      });
    },
  });
  const artifacts = names.map((n) => join(home, n));
  writeFileSync(artifacts[0], wheel);
  writeFileSync(artifacts[1], source);
  runner.on("twine", ["check", "--strict"], {}).on("uv", ["publish"], () => {
    uploaded = true;
    return {};
  });
  const args = {
    path: home,
    name: "sample",
    action: "publish",
    destination: "pypi",
    account: "alice",
    artifacts,
  };
  const { preview, result } = await callConfirmed(await connect(ctx), "pypi_registry", args);
  expect(preview.text).toContain("Partial release");
  expect(result.data.status).toBe("published");
  expect(runner.calls[0].opts.env?.PYPI_TOKEN).toBeUndefined();
  expect(runner.calls[1].args.join(" ")).not.toContain(".whl");
  expect(runner.calls[1].args.join(" ")).toContain(".tar.gz");
});
it("replaces the actual subprocess environment", async () => {
  const r = await new SpawnRunner().run(process.execPath, ["-p", "String(process.env.HOME)"], {
    replaceEnv: true,
    env: {},
  });
  expect(r.stdout.trim()).toBe("undefined");
});
const targets: Target[] = (["npm", "pypi", "testpypi"] as const).map((destination) => ({
  directory: ".",
  destination,
  environment: destination,
  manager: "npm",
  stage: destination === "npm",
  build: false,
}));
it("validates pinned combined workflows, tag triggers and publisher identity", () => {
  const yaml = generate(targets);
  expect(validate(yaml, targets).issues).toEqual([]);
  expect(yaml).toContain("npm stage publish");
  expect(validate(yaml.replace("environment: pypi", "environment: prod"), targets).issues.join()).toContain(
    "mismatch",
  );
  expect(validate(yaml.replace(/@[a-f0-9]{40}/, "@main")).issues.join()).toContain("Unpinned");
});
it("previews new workflows, preserves existing ones and prepares pending publishers", async () => {
  const { client, home } = await fixture();
  writeFileSync(join(home, "package.json"), JSON.stringify(npmDoc));
  const input = { action: "write", path: home, targets: [targets[0]] };
  const { result } = await callConfirmed(client, "package_ci", input);
  expect(result.isError).toBe(false);
  expect(readFileSync(join(home, ".github/workflows/publish.yml"), "utf8")).toContain("npm stage publish");
  expect((await call(client, "package_ci", input)).text).toContain("Workflow exists");
  const p = await call(client, "pypi_registry", {
    path: home,
    name: "demurely",
    repository: "krishchow/demurely",
    action: "trusted_publisher",
    destination: "pypi",
  });
  expect(p.data).toMatchObject({
    project: "demurely",
    owner: "krishchow",
    repository: "demurely",
    environment: "pypi",
    workflow: "publish.yml",
  });
});

it("requires a separate dispatch approval bound to the remote tag and account", async () => {
  const { home, client, runner } = await fixture();
  writeFileSync(join(home, "package.json"), JSON.stringify(npmDoc));
  const input = { path: home, targets: [targets[0]] };
  const { preview } = await callConfirmed(client, "package_ci", { ...input, action: "write" });
  const yaml = readFileSync(join(home, ".github/workflows/publish.yml"));
  const ghHomes = () => runner.calls.filter((c) => c.cmd === "gh").map((c) => c.opts.env?.HOME);
  let sha = "a".repeat(40);
  runner
    .on("gh", ["api", "user"], { stdout: "alice" })
    .on("gh", ["api", "repos/alice/demo/commits/v1"], () => ({ stdout: sha }))
    .on("gh", ["api"], { stdout: yaml.toString("base64") })
    .on("gh", ["workflow", "run"], {});
  const dispatch = { ...input, action: "dispatch", tag: "v1", repository: "alice/demo" };
  const invalid = await call(client, "package_ci", {
    ...dispatch,
    confirm_token: preview.data.confirm_token,
  });
  expect(invalid.isError).toBe(true);
  sha = "b".repeat(40);
  expect(
    (await call(client, "package_ci", { ...dispatch, confirm_token: invalid.data.confirm_token })).isError,
  ).toBe(true);
  expect(runner.calls.some((c) => c.args[0] === "workflow")).toBe(false);
  expect((await callConfirmed(client, "package_ci", dispatch)).result.isError).toBe(false);
  expect(runner.calls.filter((c) => c.args[0] === "workflow")).toHaveLength(1);
  // gh reads its token from the login keychain, which macOS finds through the real home.
  expect(new Set(ghHomes())).toEqual(new Set([home]));
});
it("packs with a restricted environment and installs the reviewed snapshot", async () => {
  const { client, runner, home, bytes } = await fixture();
  writeFileSync(join(home, "package.json"), JSON.stringify(npmDoc));
  runner
    .on("npm", ["pack"], (_cmd, argv) => {
      writeFileSync(join(argv[2], "sample.tgz"), bytes);
      return {};
    })
    .on("npm", ["install"], (_cmd, argv) => {
      expect(readFileSync(argv.at(-1)!)).toEqual(bytes);
      return {};
    })
    .on("node", ["--input-type=module"], {});
  const { result } = await callConfirmed(client, "package_build", { path: home, manager: "npm" });
  const file = result.data.manifests[0].path;
  const install = await callConfirmed(client, "package_verify", {
    path: home,
    destination: "npm",
    artifacts: [file],
  });
  expect(install.result.data.status).toBe("installation_verified");
  for (const { opts } of runner.calls) {
    expect(opts.replaceEnv).toBe(true);
    expect(opts.env?.NPM_TOKEN).toBeUndefined();
    expect(opts.env?.HOME).not.toBe(home);
  }
});
it("checks expected hashes before lookup and avoids auto-confirm under safe policy", async () => {
  const { client, args, fetch } = await fixture();
  const result = await call(client, "npm_registry", { ...args, action: "publish", sha256: ["0".repeat(64)] });
  expect(result.text).toContain("digests differ");
  expect(fetch).not.toHaveBeenCalled();
  const safe = await makeCtx({ policy: { mode: "safe" }, env: { NPM_TOKEN: token }, fetch });
  safe.runner.on("npm", ["whoami"], { stdout: '"alice"' }).on("npm", ["stage", "list"], { stdout: "[]" });
  expect(
    (await call(await connect(safe.ctx), "npm_registry", { ...args, action: "stage" })).data.status,
  ).toBe("preview");
});
it("keeps TestPyPI requests independent and normalizes project names", async () => {
  const fetch = vi.fn(async () => jsonResponse(404, {}));
  const { ctx, home } = await makeCtx({ fetch });
  await call(await connect(ctx), "pypi_registry", {
    path: home,
    name: "Demo_._Project",
    destination: "testpypi",
    action: "availability",
  });
  expect(fetch).toHaveBeenCalledWith(
    "https://test.pypi.org/pypi/demo-project/json",
    expect.objectContaining({ redirect: "error" }),
  );
});

const pyMetadata = "Name: sample\nVersion: 1.0.0\n\n";
const wheelName = "sample-1.0.0-py3-none-any.whl";
const pyWheel = () => writeZip([{ name: "sample-1.0.0.dist-info/METADATA", data: Buffer.from(pyMetadata) }]);
const testIndex =
  '[[tool.uv.index]]\nname="testpypi"\nurl="https://test.pypi.org/simple/"\npublish-url="https://test.pypi.org/legacy/"\nexplicit=true\n';
it("never resolves dependencies from TestPyPI when verifying a TestPyPI release", async () => {
  const { ctx, home, runner } = await makeCtx();
  const artifact = join(home, wheelName);
  writeFileSync(artifact, pyWheel());
  runner.on("python3", ["-m", "venv"], (_cmd, argv) => {
    const python = join(argv[2], "bin/python");
    runner.on(python, ["-m", "pip", "install"], {}).on(python, ["-I", "-c"], {});
    return {};
  });
  const { preview, result } = await callConfirmed(await connect(ctx), "package_verify", {
    path: home,
    artifacts: [artifact],
    destination: "testpypi",
  });
  expect(preview.text).toContain("install from https://pypi.org/simple/, not TestPyPI");
  expect(result.data.status).toBe("installation_verified");
  expect(result.data.install).toBe(
    "python -m pip install --index-url https://test.pypi.org/simple/ --no-deps sample==1.0.0",
  );
  const pip = runner.calls.find((c) => c.args[1] === "pip")!.args;
  expect(pip[pip.indexOf("--index-url") + 1]).toBe("https://pypi.org/simple/");
  expect(runner.calls.flatMap((c) => c.args).join(" ")).not.toContain("test.pypi.org");
});
it("reads the config files that npx exports instead of comparing their paths to a registry", async () => {
  const fetch = vi.fn(async () => jsonResponse(404, {}));
  const env: NodeJS.ProcessEnv = { PIP_CONFIG_FILE: "/dev/null" };
  const { ctx, home } = await makeCtx({ fetch, env });
  env.npm_config_userconfig = join(home, "user-npmrc");
  env.npm_config_globalconfig = join(home, "no-such-npmrc");
  writeFileSync(env.npm_config_userconfig, "fund=false\n");
  const client = await connect(ctx);
  const npm = () => call(client, "npm_registry", { action: "availability", path: home, name: "sample" });
  expect((await npm()).isError).toBe(false);
  expect(
    (
      await call(client, "pypi_registry", {
        action: "availability",
        path: home,
        name: "sample",
        destination: "pypi",
      })
    ).isError,
  ).toBe(false);
  expect(fetch).toHaveBeenCalledTimes(2);
  writeFileSync(env.npm_config_userconfig, "registry=https://private.invalid/\n");
  expect((await npm()).text).toContain("Registry conflict");
  expect(fetch).toHaveBeenCalledTimes(2);
});
it("accepts a two-index .pypirc and an explicit TestPyPI index for either destination", async () => {
  const fetch = vi.fn(async () => jsonResponse(404, {}));
  const { ctx, home } = await makeCtx({ fetch });
  writeFileSync(
    join(home, ".pypirc"),
    "[distutils]\nindex-servers =\n    pypi\n    testpypi\n\n[pypi]\nusername = __token__\n\n[testpypi]\nrepository = https://test.pypi.org/legacy/\n",
  );
  writeFileSync(join(home, "pyproject.toml"), '[project]\nname="sample"\nversion="1.0.0"\n' + testIndex);
  const client = await connect(ctx);
  for (const destination of ["pypi", "testpypi"]) {
    const r = await call(client, "pypi_registry", {
      action: "availability",
      path: home,
      name: "sample",
      destination,
    });
    expect(r.text).not.toContain("Registry conflict");
  }
  expect(fetch).toHaveBeenCalledTimes(2);
});
it("builds with python -m build's own output flag when the environment routes to TestPyPI", async () => {
  const { ctx, home, runner } = await makeCtx({ env: { UV_PUBLISH_URL: "https://test.pypi.org/legacy/" } });
  writeFileSync(join(home, "pyproject.toml"), '[project]\nname="sample"\nversion="1.0.0"\n' + testIndex);
  runner
    .on("python3", ["-m", "build", "--outdir"], (_cmd, argv) => {
      writeFileSync(join(argv[3], wheelName), pyWheel());
      return {};
    })
    .on("twine", ["check", "--strict"], {});
  const { result } = await callConfirmed(await connect(ctx), "package_build", {
    path: home,
    manager: "python",
  });
  expect(result.isError).toBe(false);
  expect(result.data.manifests[0].filename).toBe(wheelName);
  expect(release(ctx, "pypi", "sample", "1.0.0").status).toBe("built");
  expect(release(ctx, "testpypi", "sample", "1.0.0").status).toBe("built");
});
it("resolves an extensionless main and a directory types entry the way Node does", async () => {
  const { path } = await fixture();
  const archive = (doc: object) =>
    tar({
      "package/package.json": JSON.stringify({ ...npmDoc, ...doc }),
      "package/lib/index.js": "",
      "package/lib/index.d.ts": "",
    });
  writeFileSync(path, await archive({ main: "lib/index", types: "./lib" }));
  expect((await snapshot(path)).manifest.issues).toEqual([]);
  writeFileSync(path, await archive({ main: "./lib/" }));
  expect((await snapshot(path)).manifest.issues).toEqual([]);
  writeFileSync(path, await archive({ main: "lib/other" }));
  expect((await snapshot(path)).manifest.issues).toEqual(["Missing output lib/other"]);
});
it("keeps inspecting past a malformed nested manifest and bounds the source file list", async () => {
  const { client, home } = await fixture();
  writeFileSync(join(home, "package.json"), JSON.stringify(npmDoc));
  writeFileSync(join(home, "index.js"), "");
  const broken = join(home, "fixtures/broken");
  mkdirSync(broken, { recursive: true });
  writeFileSync(join(broken, "package.json"), "{ invalid");
  for (let i = 0; i < 120; i++) writeFileSync(join(home, "file" + i + ".txt"), "");
  const { data } = await call(client, "package_inspect", { path: home });
  expect(data.projects).toHaveLength(2);
  const root = data.projects.find((p: any) => p.name === "sample");
  expect(root).toMatchObject({ issues: [], files_truncated: true });
  expect(root.files).toHaveLength(100);
  expect(root.file_count).toBeGreaterThan(120);
  expect(data.projects.find((p: any) => p !== root).issues).toContain(
    "Malformed package metadata: package.json",
  );
  const build = await call(client, "package_build", { path: broken, manager: "npm" });
  expect(build.text).toContain("Malformed package metadata");
});
it("records a failed npm publish so a rebuilt tarball is not locked out", async () => {
  const { ctx, client, args, runner, path } = await fixture();
  runner.on("npm", ["publish"], { code: 1, stderr: "npm error code EOTP" });
  const input = { ...args, action: "publish" };
  expect((await callConfirmed(client, "npm_registry", input)).result.isError).toBe(true);
  expect(release(ctx, "npm", "sample", "1.0.0").status).toBe("failed");
  writeFileSync(
    path,
    await tar({ "package/package.json": JSON.stringify(npmDoc), "package/index.js": "rebuilt" }),
  );
  expect((await call(client, "npm_registry", input)).data.status).toBe("preview");
});
it("keeps a stage resumable after a failed approval and unlocks it only once npm drops the stage", async () => {
  const bytes = await tar({ "package/package.json": JSON.stringify(npmDoc), "package/index.js": "" });
  let listed = true;
  const { ctx, home, runner } = await makeCtx({
    env: { NPM_TOKEN: token },
    fetch: async () => jsonResponse(404, {}),
  });
  const path = join(home, "sample.tgz");
  writeFileSync(path, bytes);
  const stage = { id: sid, packageName: "sample", version: "1.0.0", tag: "latest" };
  runner
    .on("npm", ["whoami"], { stdout: '"alice"' })
    .on("npm", ["stage", "list"], () => ({ stdout: JSON.stringify(listed ? [stage] : []) }))
    .on("npm", ["stage", "view"], { stdout: JSON.stringify(stage) })
    .on("npm", ["stage", "download"], (_c, _a, o) => {
      writeFileSync(join(o.cwd!, "sample-1.0.0-" + sid + ".tgz"), bytes);
      return { stdout: "{}" };
    })
    .on("npm", ["stage", "approve"], { code: 1, stderr: "npm error code EOTP" });
  release(ctx, "npm", "sample", "1.0.0").save("staged", [digest(bytes)], sid);
  const client = await connect(ctx);
  const args = { path: home, name: "sample", artifacts: [path] };
  expect((await callConfirmed(client, "npm_registry", { ...args, action: "approve" })).result.isError).toBe(
    true,
  );
  expect(release(ctx, "npm", "sample", "1.0.0")).toMatchObject({ status: "staged", stage: sid });
  writeFileSync(
    path,
    await tar({ "package/package.json": JSON.stringify(npmDoc), "package/index.js": "rebuilt" }),
  );
  const restage = () => call(client, "npm_registry", { ...args, action: "stage" });
  expect((await restage()).text).toContain("Interrupted release has different digests");
  listed = false;
  const preview = await restage();
  expect(preview.data.status).toBe("preview");
  expect(preview.text).toContain("replaces that record");
});
it("reports an oversized registry response as such and times out only a stalled download", async () => {
  const big = await makeCtx({ fetch: async () => new Response(new Uint8Array(16 * 1024 * 1024 + 1)) });
  await expect(lookup(big.ctx, "npm", "sample")).rejects.toThrow("too large");
  const slow = await makeCtx({
    fetch: (async (_url: unknown, init?: RequestInit) =>
      new Response(
        new ReadableStream({
          start(c) {
            setTimeout(() => c.enqueue(new Uint8Array(1)), 20000);
            init!.signal!.addEventListener("abort", () => c.error(new Error("aborted")));
          },
        }),
      )) as typeof fetch,
  });
  vi.useFakeTimers();
  try {
    const pending = lookup(slow.ctx, "pypi", "sample").then(
      () => "done",
      (e) => String(e.message),
    );
    await vi.advanceTimersByTimeAsync(45000);
    expect(await Promise.race([pending, Promise.resolve("waiting")])).toBe("waiting");
    await vi.advanceTimersByTimeAsync(10000);
    expect(await pending).toContain("stalled");
  } finally {
    vi.useRealTimers();
  }
});
it("accepts the public npm registry flag wherever it sits in a run block", () => {
  const doc = parseYaml(generate([targets[0]]));
  const step = doc.jobs.publish_0.steps.at(-1);
  const flag = "--registry=https://registry.npmjs.org/";
  expect(step.run).toContain(flag);
  for (const form of [
    flag + "\necho done\n",
    "--registry https://registry.npmjs.org",
    '--registry="https://registry.npmjs.org/" --dry-run',
  ]) {
    step.run = 'npm stage publish "$1" --ignore-scripts --access public ' + form;
    expect(validate(toYaml(doc), [targets[0]]).issues).toEqual([]);
  }
  step.run = "npm stage publish --registry=https://registry.npmjs.org.private.invalid/\n";
  expect(validate(toYaml(doc), [targets[0]]).issues).toContain("Unsupported npm registry");
});

it("accepts pypi.org as the install index for a TestPyPI release and blocks Yarn's publish registry variable", async () => {
  const fetch = vi.fn(async () => jsonResponse(404, {}));
  const env: NodeJS.ProcessEnv = { PIP_INDEX_URL: "https://pypi.org/simple/" };
  const { ctx, home } = await makeCtx({ fetch, env });
  mkdirSync(join(home, ".config/pip"), { recursive: true });
  writeFileSync(join(home, ".config/pip/pip.conf"), "[global]\nindex-url = https://pypi.org/simple\n");
  writeFileSync(join(home, "pyproject.toml"), "[[tool.uv.index]]\nurl='https://test.pypi.org/simple/'\n");
  const client = await connect(ctx);
  for (const destination of ["testpypi", "pypi"]) {
    const r = await call(client, "pypi_registry", {
      action: "availability",
      path: home,
      name: "sample",
      destination,
    });
    expect(r.text).not.toContain("Registry conflict");
  }
  expect(fetch).toHaveBeenCalledTimes(2);
  env.YARN_NPM_PUBLISH_REGISTRY = "https://private.invalid";
  const npm = await call(client, "npm_registry", { action: "availability", path: home, name: "sample" });
  expect(npm.text).toContain("Registry conflict");
  expect(fetch).toHaveBeenCalledTimes(2);
});
it("leaves the dist-tag to npm unless one is chosen and refuses an untagged prerelease", async () => {
  const { client, args, runner, path } = await fixture();
  runner.on("npm", ["publish"], {});
  const publish = () => runner.calls.filter((c) => c.args[0] === "publish").at(-1)!.args;
  await callConfirmed(client, "npm_registry", { ...args, action: "publish" });
  expect(publish().join(" ")).not.toContain("--tag");
  await callConfirmed(client, "npm_registry", { ...args, action: "publish", tag: "next" });
  expect(publish()).toContain("--tag=next");
  const beta = { ...npmDoc, version: "1.0.0-beta.1" };
  writeFileSync(path, await tar({ "package/package.json": JSON.stringify(beta), "package/index.js": "" }));
  const untagged = await call(client, "npm_registry", { ...args, action: "publish" });
  expect(untagged.text).toContain("prerelease needs an explicit tag");
  expect((await call(client, "npm_registry", { ...args, action: "publish", tag: "beta" })).data.status).toBe(
    "preview",
  );
});
it("generates an explicit tarball path and flags a bare one or a stored token beside the workflow token", () => {
  const yaml = generate([targets[0]]);
  expect(yaml).toContain("set -- ./release/*.tgz");
  const doc = parseYaml(yaml);
  const steps = doc.jobs.publish_0.steps;
  const step = steps.at(-1);
  const generated = step.run;
  const check = () => validate(toYaml(doc), [targets[0]]).issues;
  for (const run of [
    generated.replace("./release/", "release/"),
    "npm stage publish release/sample-1.0.0.tgz --registry=https://registry.npmjs.org/",
  ]) {
    step.run = run;
    expect(check()).toContain("npm publish needs an explicit ./ path");
  }
  step.run = generated;
  steps[0].env = { GH_TOKEN: "$" + "{{ github.token }}" };
  expect(check()).toEqual([]);
  step.env = { NODE_AUTH_TOKEN: "$" + "{{ secrets.NPM_TOKEN }}" };
  expect(check()).toContain("Check for static publishing credentials");
});
it("puts the digest and blockers before the file list and skips the import for a types-only package", async () => {
  const { path } = await fixture();
  writeFileSync(
    path,
    await tar({
      "package/package.json": JSON.stringify({ name: "sample", version: "1.0.0", types: "index.d.ts" }),
      "package/index.d.ts": "",
    }),
  );
  const { manifest } = await snapshot(path);
  expect(manifest.library).toBe(false);
  expect(Object.keys(manifest).slice(0, 4)).toEqual(["filename", "size", "sha256", "issues"]);
  expect(Object.keys(manifest).at(-1)).toBe("files");
  expect(manifest.file_count).toBe(2);
});
it("keeps a built archive that has a blocker and names the blocker", async () => {
  const { client, runner, home } = await fixture();
  writeFileSync(join(home, "package.json"), JSON.stringify(npmDoc));
  const blocked = await tar({
    "package/package.json": JSON.stringify(npmDoc),
    "package/index.js": "",
    "package/test/server.pem": "x",
  });
  runner.on("npm", ["pack"], (_cmd, argv) => {
    writeFileSync(join(argv[2], "sample.tgz"), blocked);
    return {};
  });
  const { result } = await callConfirmed(client, "package_build", { path: home, manager: "npm" });
  expect(result.isError).toBe(true);
  expect(result.text).toContain("Sensitive file present: test/server.pem");
  expect(existsSync(result.data.artifacts[0])).toBe(true);
});
it("settles a verified Python release and unlocks an abandoned upload only once it is old", async () => {
  const now = new Date("2026-12-01T00:00:00Z");
  const wheel = pyWheel();
  const source = await tar({ "sample-1.0.0/PKG-INFO": pyMetadata });
  const names = [wheelName, "sample-1.0.0.tar.gz"];
  let remote: string[] = [];
  const { ctx, home } = await makeCtx({
    now,
    env: { PYPI_TOKEN: "pypi-example" },
    fetch: async (input) => {
      const url = String(input);
      if (url.includes("files.pythonhosted.org"))
        return new Response(new Uint8Array(url.endsWith("whl") ? wheel : source));
      if (!remote.length) return jsonResponse(404, {});
      return jsonResponse(200, {
        info: npmDoc,
        urls: remote.map((filename) => ({ filename, url: "https://files.pythonhosted.org/" + filename })),
      });
    },
  });
  const artifacts = names.map((n) => join(home, n));
  writeFileSync(artifacts[0], wheel);
  writeFileSync(artifacts[1], source);
  const client = await connect(ctx);
  const args = { path: home, name: "sample", destination: "pypi", account: "alice" };
  const state = () => release(ctx, "pypi", "sample", "1.0.0");
  const publish = () => call(client, "pypi_registry", { ...args, action: "publish", artifacts });
  state().save("publishing", ["0".repeat(64)]);
  expect((await publish()).text).toContain("Interrupted release has different digests");
  now.setTime(now.getTime() + 16 * 60000);
  const replaced = await publish();
  expect(replaced.data.status).toBe("preview");
  expect(replaced.text).toContain("replaces that record");
  remote = [names[0]];
  await call(client, "pypi_registry", { ...args, action: "verify", artifacts: [artifacts[0]] });
  expect(state().status).toBe("published");
  const added = await publish();
  expect(added.data.status).toBe("preview");
  expect(added.text).toContain("Partial release");
});

it("passes certificate bundles to subprocesses but not proxies", () => {
  vi.stubEnv("NODE_EXTRA_CA_CERTS", "/etc/corp-ca.pem");
  vi.stubEnv("SSL_CERT_FILE", "/etc/corp-ca.pem");
  vi.stubEnv("HTTPS_PROXY", "http://user:secret@proxy.invalid:8080");
  try {
    const { env } = isolated("/tmp/home");
    expect(env).toMatchObject({ NODE_EXTRA_CA_CERTS: "/etc/corp-ca.pem", SSL_CERT_FILE: "/etc/corp-ca.pem" });
    expect(JSON.stringify(env)).not.toContain("proxy.invalid");
  } finally {
    vi.unstubAllEnvs();
  }
});
