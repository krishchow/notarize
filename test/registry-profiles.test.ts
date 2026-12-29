import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { pack } from "tar-stream";
import { expect, it, vi } from "vitest";
import { writeZip } from "../src/chrome/zip";
import { digest } from "../src/distribution/manifest";
import { call, callConfirmed, connect, jsonResponse, makeCtx } from "./helpers";

const name = "@example/kit",
  version = "1.0.0";
const github = {
  provider: "github",
  format: "npm",
  owner: "example",
  packages: [name],
  publish: true,
  token_env: "READ",
  write_token_env: "WRITE",
};
const aws = {
  provider: "codeartifact",
  domain: "example",
  owner: "123456789012",
  repository: "packages",
  region: "us-east-1",
  publish: true,
};
const profiles = {
  gh: github,
  aws: { ...aws, format: "npm", mirror_from_github: "gh", packages: [name] },
  py: { ...aws, format: "pypi", packages: ["example_kit"] },
};
const base = "https://example-123456789012.d.codeartifact.us-east-1.amazonaws.com/";
const gh = "https://npm.pkg.github.com/";
async function tar(file: string, body: string) {
  const stream = pack();
  stream.entry({ name: file }, body);
  stream.finalize();
  const parts: Buffer[] = [];
  for await (const chunk of stream) parts.push(chunk as Buffer);
  return gzipSync(Buffer.concat(parts));
}
async function fixture() {
  const fetch = vi.fn<typeof globalThis.fetch>();
  const { ctx, home, runner } = await makeCtx({
    env: { READ: "ghp_read", WRITE: "ghp_write", OTHER: "unrelated" },
    fetch,
  });
  mkdirSync(join(home, ".notarize"), { recursive: true });
  const file = join(home, ".notarize", "registries.json");
  writeFileSync(file, JSON.stringify(profiles), { mode: 0o600 });
  const bytes = await tar(
    "package/package.json",
    JSON.stringify({ name, version, publishConfig: { access: "restricted", registry: gh } }),
  );
  const path = join(home, "kit.tgz");
  writeFileSync(path, bytes);
  const args = { path: home, name, profile: "gh", action: "publish", artifacts: [path] };
  let caller = "alice",
    awsPublished = false,
    githubPublished = false;
  const download = gh + "download/@example/kit/1.0.0/abcd";
  fetch.mockImplementation(async (input, opts) => {
    const url = String(input);
    expect(opts?.redirect).toBe(url === download ? "manual" : "error");
    if (url === "https://api.github.com/user") return jsonResponse(200, { id: 1, login: caller });
    expect(opts?.headers).toEqual({ Authorization: "Bearer ghp_read" });
    if (url === download) return new Response(new Uint8Array(bytes));
    if (url !== gh + "@example%2fkit") throw Error("Unapproved URL");
    return githubPublished
      ? jsonResponse(200, { name, versions: { [version]: { name, version, dist: { tarball: download } } } })
      : jsonResponse(404, {});
  });
  runner
    .on("aws", ["sts", "get-caller-identity"], () => ({
      stdout: JSON.stringify({ Arn: "arn:aws:iam::123456789012:user/" + caller }),
    }))
    .on("aws", ["codeartifact", "get-repository-endpoint"], (_c, a) => ({
      stdout: JSON.stringify({ repositoryEndpoint: base + a[a.indexOf("--format") + 1] + "/packages/" }),
    }))
    .on("aws", ["codeartifact", "get-authorization-token"], {
      stdout: JSON.stringify({ authorizationToken: "awsSecret" }),
    });
  const client = await connect(ctx);
  return {
    runner,
    client,
    home,
    fetch,
    file,
    args,
    bytes,
    change: () => {
      caller = "bob";
    },
    publishGH: () => {
      githubPublished = true;
    },
    publishAWS: () => {
      awsPublished = true;
    },
    inAWS: () => awsPublished,
  };
}
it("publishes the same reviewed bytes independently to GitHub and CodeArtifact and skips exact matches", async () => {
  const f = await fixture();
  const { runner, client, args, bytes } = f;
  runner.on("aws", ["codeartifact", "list-package-version-assets"], (_c, a) => {
    expect(a).toContain("kit");
    expect(a).toContain("example");
    return f.inAWS()
      ? {
          stdout: JSON.stringify({
            package: "kit",
            version,
            namespace: "example",
            format: "npm",
            assets: [{ name: "package.tgz", hashes: { "SHA-256": digest(bytes) } }],
          }),
        }
      : {
          code: 254,
          stderr:
            "An error occurred (ResourceNotFoundException) when calling the ListPackageVersionAssets operation: missing",
        };
  });
  const calls: string[] = [];
  runner.on("npm", ["publish"], (_c, a, o) => {
    const endpoint = calls.length ? base + "npm/packages/" : gh;
    expect(o.replaceEnv).toBe(true);
    expect(o.env?.OTHER).toBeUndefined();
    expect(o.env?.REGISTRY_TOKEN).toBe(calls.length ? "awsSecret" : "ghp_write");
    expect(readFileSync(o.env!.NPM_CONFIG_USERCONFIG!, "utf8")).toContain(
      endpoint.slice(6) + ":_authToken=$" + "{REGISTRY_TOKEN}",
    );
    expect(a).toContain("--@example:registry=" + endpoint);
    expect(a).toContain("--ignore-scripts");
    expect(a.join(" ")).not.toContain("public");
    expect(readFileSync(a[1])).toEqual(bytes);
    if (calls.length) f.publishAWS();
    else f.publishGH();
    calls.push(endpoint);
    return {};
  });
  for (const profile of ["gh", "aws"]) {
    const input = { ...args, profile };
    const { preview, result } = await callConfirmed(client, "npm_registry", input);
    expect(preview.text).toContain(digest(bytes));
    expect(result.data.status).toBe("published");
    expect(JSON.stringify({ preview, result })).not.toMatch(/ghp_|awsSecret/);
    expect((await call(client, "npm_registry", input)).data.status).toBe("published");
  }
  expect(calls).toEqual([gh, base + "npm/packages/"]);
});
it.each(["uv", "twine"])("reconciles a partial private Python release using %s", async (uploader) => {
  const f = await fixture();
  const { home, runner, client } = f;
  const metadata = "Name: example-kit\nVersion: 1.0.0\nClassifier: Private :: Internal\n\n";
  const archives = [
    writeZip([{ name: "example_kit-1.0.0.dist-info/METADATA", data: Buffer.from(metadata) }]),
    await tar("example_kit-1.0.0/PKG-INFO", metadata),
  ];
  const names = ["example_kit-1.0.0-py3-none-any.whl", "example_kit-1.0.0.tar.gz"];
  const artifacts = names.map((n, i) => {
    const path = join(home, n);
    writeFileSync(path, archives[i]);
    return path;
  });
  runner
    .on("aws", ["codeartifact", "list-package-version-assets"], () => ({
      stdout: JSON.stringify({
        package: "example-kit",
        format: "pypi",
        version,
        assets: names
          .slice(0, f.inAWS() ? 2 : 1)
          .map((name, i) => ({ name, hashes: { "SHA-256": digest(archives[i]) } })),
      }),
    }))
    .on("twine", ["check", "--strict"], {})
    .on(uploader, [uploader === "uv" ? "publish" : "upload"], (_c, a, o) => {
      expect(a).toContain(base + "pypi/packages/");
      expect(a.join(" ")).not.toContain(".whl");
      expect(a.at(-1)).toContain(".tar.gz");
      const prefix = uploader === "uv" ? "UV_PUBLISH_" : "TWINE_";
      expect(o.env?.[prefix + "USERNAME"]).toBe("aws");
      expect(o.env?.[prefix + "PASSWORD"]).toBe("awsSecret");
      f.publishAWS();
      return {};
    });
  const { result } = await callConfirmed(client, "pypi_registry", {
    path: home,
    name: "example_kit",
    artifacts,
    action: "publish",
    profile: "py",
    uploader,
  });
  expect(result.data.matched).toEqual(names);
  expect(f.fetch).not.toHaveBeenCalled();
});
it("rejects profile and routing conflicts offline", async () => {
  const { client, args, home, fetch, runner, file } = await fixture();
  for (const change of [
    { action: "stage" },
    { name: "@other/kit" },
    { profile: "py" },
    { profile: "missing" },
    { token_env: "OTHER" },
  ])
    expect((await call(client, "npm_registry", { ...args, ...change })).isError).toBe(true);
  expect((await call(client, "pypi_registry", { ...args, profile: "py", destination: "pypi" })).isError).toBe(
    true,
  );
  writeFileSync(file, JSON.stringify({ gh: { ...github, publish: false } }));
  expect((await call(client, "npm_registry", args)).text).toContain("read-only");
  writeFileSync(file, JSON.stringify(profiles));
  writeFileSync(join(home, ".npmrc"), "@example:registry=https://registry.npmjs.org/");
  expect((await call(client, "npm_registry", args)).text).toContain("conflict");
  chmodSync(file, 0o644);
  expect((await call(client, "npm_registry", args)).text).toContain("0600");
  expect(fetch).not.toHaveBeenCalled();
  expect(runner.calls).toHaveLength(0);
});
it("invalidates approval on changed principal or profile revision", async () => {
  const { client, args, change, file, runner } = await fixture();
  const preview = await call(client, "npm_registry", args);
  change();
  const retry = await call(client, "npm_registry", { ...args, confirm_token: preview.data.confirm_token });
  expect(retry.isError).toBe(true);
  writeFileSync(file, JSON.stringify({ gh: { ...github, packages: [name, "@example/other"] } }));
  expect(
    (await call(client, "npm_registry", { ...args, confirm_token: retry.data.confirm_token })).isError,
  ).toBe(true);
  expect(runner.calls).toHaveLength(0);
});
it("never interprets AWS access denial as an absent version", async () => {
  const { client, args, runner } = await fixture();
  runner.on("aws", ["codeartifact", "list-package-version-assets"], {
    code: 254,
    stderr: "AccessDeniedException awsSecret",
  });
  const result = await call(client, "npm_registry", { ...args, profile: "aws" });
  expect(result.isError).toBe(true);
  expect(result.text).not.toContain("awsSecret");
  expect(runner.calls.some((c) => c.cmd === "npm" || c.args.includes("get-authorization-token"))).toBe(false);
});
it("requires a verified upstream tarball before minting a mirror token", async () => {
  const { client, args, runner } = await fixture();
  runner.on("aws", ["codeartifact", "list-package-version-assets"], {
    code: 254,
    stderr:
      "An error occurred (ResourceNotFoundException) when calling the ListPackageVersionAssets operation: missing",
  });
  const result = await call(client, "npm_registry", { ...args, profile: "aws" });
  expect(result.text).toContain("GitHub source bytes");
  expect(runner.calls.some((c) => c.cmd === "npm" || c.args.includes("get-authorization-token"))).toBe(false);
});
it("rejects GitHub downloads outside the registry without forwarding credentials", async () => {
  const { client, args, fetch } = await fixture();
  fetch.mockResolvedValueOnce(jsonResponse(200, { login: "alice", id: 1 })).mockResolvedValueOnce(
    jsonResponse(200, {
      name,
      versions: { [version]: { name, version, dist: { tarball: "https://other.invalid/kit.tgz" } } },
    }),
  );
  expect((await call(client, "npm_registry", { ...args, action: "verify" })).text).toContain(
    "download route",
  );
  expect(fetch).toHaveBeenCalledTimes(2);
});
it("supports a repository-bound Actions token and rejects a different workflow", async () => {
  const { ctx, home } = await makeCtx({
    env: { READ: "ghs_example", GITHUB_ACTIONS: "true", GITHUB_REPOSITORY: "example/kit" },
    fetch: async (url) =>
      String(url) === "https://api.github.com/repos/example/kit"
        ? jsonResponse(200, { full_name: "example/kit", id: 42 })
        : jsonResponse(404, {}),
  });
  mkdirSync(join(home, ".notarize"), { recursive: true });
  const file = join(home, ".notarize", "registries.json");
  const client = await connect(ctx);
  for (const repository of ["example/kit", "example/fork"]) {
    writeFileSync(file, JSON.stringify({ gh: { ...github, repository } }), { mode: 0o600 });
    const result = await call(client, "npm_registry", {
      path: home,
      name,
      action: "auth_status",
      profile: "gh",
    });
    if (repository === "example/kit") expect(result.data.account).toBe("Actions example/kit #42");
    else expect(result.isError).toBe(true);
  }
});
it("refuses to mint a token when AWS returns a different repository", async () => {
  const f = await fixture();
  writeFileSync(f.file, JSON.stringify({ aws: { ...profiles.aws, repository: "other" } }));
  const result = await call(f.client, "npm_registry", { ...f.args, profile: "aws" });
  expect(result.text).toContain("endpoint mismatch");
  expect(f.runner.calls.some((c) => c.args.includes("get-authorization-token"))).toBe(false);
});

it("accepts a CodeArtifact login URL with credentials and npm's restated default registry", async () => {
  const { client, home, args } = await fixture();
  mkdirSync(join(home, ".config/pip"), { recursive: true });
  writeFileSync(
    join(home, ".config/pip/pip.conf"),
    "[global]\nindex-url = https://aws:secretToken@" + base.slice(8) + "pypi/packages/simple/\n",
  );
  const py = await call(client, "pypi_registry", {
    action: "auth_status",
    path: home,
    name: "example_kit",
    profile: "py",
  });
  expect(py.isError).toBe(false);
  expect(py.text).not.toContain("secretToken");
  const status = { ...args, action: "auth_status", artifacts: undefined };
  writeFileSync(join(home, ".npmrc"), "registry=https://registry.npmjs.org/\n@example:registry=" + gh + "\n");
  expect((await call(client, "npm_registry", status)).isError).toBe(false);
  writeFileSync(join(home, ".npmrc"), "registry=https://private.invalid/\n");
  expect((await call(client, "npm_registry", status)).text).toContain("conflict");
});
it("matches an Actions token to a workflow repository whose owner has capital letters", async () => {
  const repository = "Example/Kit";
  const { ctx, home } = await makeCtx({
    env: { READ: "ghs_workflow", GITHUB_ACTIONS: "true", GITHUB_REPOSITORY: repository },
    fetch: async (input) => {
      expect(String(input)).toBe("https://api.github.com/repos/" + repository);
      return jsonResponse(200, { id: 7, full_name: repository });
    },
  });
  mkdirSync(join(home, ".notarize"), { recursive: true });
  writeFileSync(
    join(home, ".notarize", "registries.json"),
    JSON.stringify({ gh: { ...github, repository } }),
    { mode: 0o600 },
  );
  const r = await call(await connect(ctx), "npm_registry", {
    action: "auth_status",
    path: home,
    name,
    profile: "gh",
  });
  expect(r.data.account).toBe("Actions Example/Kit #7");
});

it("follows GitHub's one redirect to its file store without the token and refuses any other host", async () => {
  const bytes = await tar(
    "package/package.json",
    JSON.stringify({ name, version, publishConfig: { access: "restricted", registry: gh } }),
  );
  const download = gh + "download/@example/kit/1.0.0/abcd";
  let store = "https://pkg-npm.githubusercontent.com";
  const { ctx, home } = await makeCtx({
    env: { READ: "ghp_read" },
    fetch: async (input, opts) => {
      const url = String(input);
      if (url === "https://api.github.com/user") return jsonResponse(200, { id: 1, login: "alice" });
      if (url === gh + "@example%2fkit")
        return jsonResponse(200, {
          name,
          versions: { [version]: { name, version, dist: { tarball: download } } },
        });
      if (url === download) {
        expect(opts?.redirect).toBe("manual");
        expect(opts?.headers).toEqual({ Authorization: "Bearer ghp_read" });
        return new Response(null, { status: 302, headers: { location: store + "/blob?sig=signed" } });
      }
      expect(url).toBe(store + "/blob?sig=signed");
      expect(opts?.redirect).toBe("error");
      expect(opts?.headers).toBeUndefined();
      return new Response(new Uint8Array(bytes));
    },
  });
  mkdirSync(join(home, ".notarize"), { recursive: true });
  writeFileSync(join(home, ".notarize", "registries.json"), JSON.stringify({ gh: github }), { mode: 0o600 });
  const path = join(home, "kit.tgz");
  writeFileSync(path, bytes);
  const client = await connect(ctx);
  const verify = () =>
    call(client, "npm_registry", { path: home, name, profile: "gh", action: "verify", artifacts: [path] });
  expect((await verify()).data.status).toBe("published");
  store = "https://files.invalid";
  expect((await verify()).text).toContain("Untrusted download origin");
});
