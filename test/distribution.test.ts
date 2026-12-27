import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { pack } from "tar-stream";
import { expect, it, vi } from "vitest";
import { writeZip } from "../src/chrome/zip";
import { SpawnRunner } from "../src/core/exec";
import { snapshot } from "../src/distribution/artifacts";
import { release } from "../src/distribution/state";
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
  expect(manifest.issues).toContain("Sensitive file present");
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
  ["pip.conf", "[global]\nextra-index-url=https://private.invalid", "pypi"],
  ["env", "https://private.invalid", "pypi"],
])("blocks %s before public requests", async (file, config, id) => {
  const fetch = vi.fn();
  const { ctx, home, runner } = await makeCtx({
    fetch,
    env: file === "env" ? { PIP_INDEX_URL: config } : {},
  });
  if (file !== "env") writeFileSync(join(home, file), config);
  const r = await call(await connect(ctx), id + "_registry", {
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
