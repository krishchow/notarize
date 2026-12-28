import { ok } from "../core/exec";
import type { ToolContext } from "../tools/types";
import { fail, type RegistryId, registries } from "./registry";
import { isolated, LONG_RUN } from "./run";
export function publisher(
  id: RegistryId,
  project: string,
  repo?: string,
  workflow = "publish.yml",
  environment: string = id,
) {
  if (!repo) fail("Supply repository as owner/repo.");
  const [owner, repository] = repo.split("/");
  return {
    project,
    owner,
    repository,
    workflow,
    environment,
    dashboard: new URL("/manage/account/publishing/", registries[id].metadata).href,
    permissions: "id-token: write",
    subject: "repo:" + repo + ":environment:" + environment,
  };
}
export async function upload(
  ctx: ToolContext,
  id: RegistryId,
  tool: "uv" | "twine",
  dir: string,
  paths: string[],
  token: string,
  signal: AbortSignal,
  endpoint?: string,
) {
  const opts = isolated(dir, dir, signal, LONG_RUN);
  const uv = tool === "uv";
  const argv = uv
    ? ["publish", "--trusted-publishing", "never", "--publish-url", endpoint ?? registries[id].upload]
    : ["upload", "--non-interactive", "--repository-url", endpoint ?? registries[id].upload];
  const auth = endpoint
    ? uv
      ? { UV_PUBLISH_USERNAME: "aws", UV_PUBLISH_PASSWORD: token }
      : { TWINE_USERNAME: "aws", TWINE_PASSWORD: token }
    : uv
      ? { UV_PUBLISH_TOKEN: token }
      : { TWINE_USERNAME: "__token__", TWINE_PASSWORD: token };
  const result = await ctx.runner.run(tool, [...argv, ...paths], {
    ...opts,
    env: { ...opts.env, ...auth },
    secrets: [token],
  });
  return ok(result);
}
