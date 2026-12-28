import { parse, stringify } from "yaml";
import { fail, type RegistryId, registries } from "./registry";

export type Target = {
  directory: string;
  destination: RegistryId;
  environment: string;
  stage: boolean;
  manager: "npm" | "pnpm" | "yarn";
  build: boolean;
};
const checkout = "actions/checkout@11d5960a326750d5838078e36cf38b85af677262";
const setupNode = "actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020";
const setupPython = "actions/setup-python@a26af69be951a213d495a4c3e4e4022e16d87065";
const upload = "actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02";
const download = "actions/download-artifact@d3f86a106a0bac45b974a628896c90dbdf5c8093";
const publish = "pypa/gh-action-pypi-publish@7245906fb61fa33a13554f9d5fb856fe61758086";
function strings(value: unknown): string[] {
  if (typeof value === "string") return [value];
  return value && typeof value === "object" ? Object.values(value).flatMap(strings) : [];
}
export function generate(targets: Target[]) {
  const jobs: Record<string, unknown> = {};
  for (const [i, t] of targets.entries()) {
    const npm = t.destination === "npm",
      name = "packages-" + i,
      build = "build_" + i;
    const setup = npm
      ? { uses: setupNode, with: { "node-version": "26" } }
      : { uses: setupPython, with: { "python-version": "3.13" } };
    const manager = t.manager;
    const cli = manager === "npm" ? "npm" : "npx --yes corepack@0.34.0 " + manager;
    const pack =
      cli + (manager === "yarn" ? ' pack --out "$OUT/package.tgz"' : ' pack --pack-destination "$OUT"');
    const commands = npm
      ? [
          manager === "npm"
            ? "npm ci"
            : cli + " install " + (manager === "pnpm" ? "--frozen-lockfile" : "--immutable"),
          ...(t.build ? [cli + " run build"] : []),
          pack,
        ]
      : [
          "python -m pip install build twine",
          'python -m build --outdir "$OUT"',
          'python -m twine check --strict "$OUT"/*.whl "$OUT"/*.tar.gz',
        ];
    const glob = npm ? "./*.tgz" : "./*.whl ./*.tar.gz";
    const hash = "sha256sum " + glob + " > SHA256SUMS";
    jobs[build] = {
      "runs-on": "ubuntu-latest",
      permissions: { contents: "read" },
      outputs: { checksum: "$" + "{{ steps.hash.outputs.checksum }}" },
      steps: [
        { uses: checkout, with: { "persist-credentials": false } },
        setup,
        {
          "working-directory": t.directory,
          run: ['OUT="$RUNNER_TEMP/' + name + '"', 'mkdir "$OUT"', ...commands].join("\n"),
        },
        {
          id: "hash",
          run: [
            'cd "$RUNNER_TEMP/' + name + '"',
            hash,
            'echo "checksum=$(sha256sum SHA256SUMS | cut -d \' \' -f1)" >> "$GITHUB_OUTPUT"',
          ].join("\n"),
        },
        {
          uses: upload,
          with: { name, path: "$" + "{{ runner.temp }}/" + name, "if-no-files-found": "error" },
        },
      ],
    };
    jobs["publish_" + i] = {
      needs: build,
      "runs-on": "ubuntu-latest",
      if: "github.ref_type == 'tag'",
      environment: t.environment,
      permissions: { contents: "read", "id-token": "write" },
      steps: [
        { uses: download, with: { name, path: "release" } },
        {
          env: { EXPECTED: "$" + "{{ needs." + build + ".outputs.checksum }}" },
          run: [
            "cd release",
            'test -n "$EXPECTED"',
            'test "$(sha256sum SHA256SUMS | cut -d \' \' -f1)" = "$EXPECTED"',
            "sha256sum " + glob + " | cmp - SHA256SUMS",
            "sha256sum --check --strict SHA256SUMS",
            'test "$(find . -mindepth 1 | wc -l)" -eq "$(($(wc -l < SHA256SUMS) + 1))"',
            "rm SHA256SUMS",
          ].join("\n"),
        },
        ...(npm
          ? [
              setup,
              {
                run:
                  // An explicit ./ path: npm reads a bare release/x.tgz as the GitHub repository release/x.tgz.
                  'set -- ./release/*.tgz\ntest "$#" = 1\nnpm ' +
                  (t.stage ? "stage " : "") +
                  'publish "$1" --ignore-scripts --access public --registry=https://registry.npmjs.org/',
              },
            ]
          : [
              {
                uses: publish,
                with: { "packages-dir": "release/", "repository-url": registries[t.destination].upload },
              },
            ]),
      ],
    };
  }
  return stringify(
    {
      name: "Publish reviewed packages",
      on: { workflow_dispatch: {}, push: { tags: ["v*"] } },
      permissions: {},
      jobs,
    },
    { lineWidth: 0, aliasDuplicateObjects: false },
  );
}
export function validate(text: string, targets: Target[] = []) {
  let doc: any;
  try {
    doc = parse(text, { maxAliasCount: 20 });
  } catch {
    fail("Invalid workflow YAML.");
  }
  const issues: string[] = [],
    environments: string[] = [];
  if (!doc?.on || !("workflow_dispatch" in Object(doc.on))) issues.push("Missing manual dispatch");
  if (!doc?.on?.push?.tags) issues.push("Missing tag trigger");
  if (Object.values(doc?.permissions ?? {}).includes("write") || doc?.permissions === "write-all")
    issues.push("Excess workflow permissions");
  let count = 0;
  for (const [name, job] of Object.entries<any>(doc?.jobs ?? {})) {
    const steps = job.steps ?? [];
    if (!Array.isArray(steps)) fail("Expected workflow job steps.");
    const body = JSON.stringify(steps);
    if (
      job.permissions === "write-all" ||
      Object.entries(job.permissions ?? {}).some(([key, value]) => value === "write" && key !== "id-token")
    )
      issues.push("Excess job permissions");
    if (job.uses && !/@[a-f0-9]{40}$/.test(job.uses)) issues.push("Unpinned reusable workflow");
    for (const step of steps)
      if (step.uses && !/@[a-f0-9]{40}$/.test(step.uses)) issues.push("Unpinned action in " + name);
    if (!/gh-action-pypi-publish|npm (?:stage )?publish|uv publish|twine upload/.test(body)) {
      if (job.permissions?.["id-token"] === "write") issues.push("OIDC granted outside publication");
      continue;
    }
    const env = job.environment?.name ?? job.environment;
    if (typeof env !== "string" || !env) issues.push("Missing protected environment");
    else environments.push(env);
    if (job.permissions?.["id-token"] !== "write") issues.push("Missing job id-token: write");
    if (!job.needs || /actions\/checkout/.test(body)) issues.push("Separate build and publish jobs");
    if (!/sha256sum (?:--check|-c)/.test(body) || /--ignore-missing/.test(body))
      issues.push("Require complete checksum verification");
    // Drop the entries whose value is exactly the workflow token, and the names they define, then
    // test what is left: one allowed use must not switch the check off for the rest of the job.
    const workflowToken = /\$\{\{\s*(?:github\.token|secrets\.GITHUB_TOKEN)\s*\}\}/g;
    const allowed: string[] = [];
    const scrub = (value: unknown): unknown => {
      if (Array.isArray(value)) return value.map(scrub);
      if (!value || typeof value !== "object") return value;
      return Object.fromEntries(
        Object.entries(value).flatMap(([k, v]) => {
          if (typeof v === "string" && !v.replace(workflowToken, "").trim() && v.trim()) {
            allowed.push(k);
            return [];
          }
          return [[k, scrub(v)]];
        }),
      );
    };
    let rest = JSON.stringify(scrub({ workflow: doc.env, job: job.env, steps })).replace(workflowToken, "");
    for (const k of allowed) rest = rest.replaceAll(k, "");
    if (/(?:_TOKEN|password|secrets\.)/.test(rest)) issues.push("Check for static publishing credentials");
    const t = targets[count++];
    const pyStep = steps.find((s) => s.uses?.startsWith("pypa/gh-action-pypi-publish@"));
    const pyDestination = pyStep?.with?.["repository-url"] ?? registries.pypi.upload;
    if (pyStep && ![registries.pypi.upload, registries.testpypi.upload].includes(pyDestination))
      issues.push("Unsupported Python upload destination");
    // Read the raw step text: in the JSON form a line ending is the two characters \n, not whitespace.
    const flags = strings(steps).flatMap((s) =>
      [...s.matchAll(/--registry(?:=|\s+)(\S*)/g)].map((m) => m[1]),
    );
    if (flags.some((v) => v.replace(/^["']|["']$/g, "").replace(/\/$/, "") !== "https://registry.npmjs.org"))
      issues.push("Unsupported npm registry");
    // npm reads a bare a/b.tgz as the GitHub repository a/b.tgz, so a tarball must be an explicit path.
    const bare = (arg: string) => !/^[./$~-]/.test(arg) && arg.includes("/");
    const unsafe = strings(steps).some((run) =>
      [...run.matchAll(/npm\s+(?:stage\s+)?publish[ \t]+(\S+)/g)].some((m) => {
        const arg = m[1].replace(/^["']|["']$/g, "");
        const glob = /^\$\{?\d/.test(arg)
          ? run.match(/set\s+--\s+(\S+)/)?.[1]?.replace(/^["']/, "")
          : undefined;
        return bare(arg) || (glob !== undefined && bare(glob));
      }),
    );
    if (unsafe) issues.push("npm publish needs an explicit ./ path");
    if (!job.if?.includes("github.ref_type") || !job.if.includes("tag"))
      issues.push("Require tag-scoped publication");
    if (!/actions\/download-artifact|gh release download/.test(body))
      issues.push("Missing artifact transfer");

    if (
      t &&
      (env !== t.environment ||
        (t.destination === "npm"
          ? !body.includes(t.stage ? "npm stage publish" : "npm publish")
          : !body.includes("gh-action-pypi-publish") || pyDestination !== registries[t.destination].upload))
    )
      issues.push("Trusted publisher destination, operation or environment mismatch");
  }
  if (!count || (targets.length && count !== targets.length)) issues.push("Unexpected publication job count");
  return { issues, environments };
}
