import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ok } from "../core/exec";
import type { JobHandle } from "../core/jobs";
import { ToolError, type ToolOutput } from "../core/result";
import { detachedOutput } from "../tools/detached";
import type { ToolContext } from "../tools/types";
import { fail } from "./registry";

export async function temporary<T>(fn: (dir: string) => Promise<T>, keep = false) {
  const dir = await mkdtemp(join(tmpdir(), "notarize-dist-"));
  let retained = false;
  try {
    const result = await fn(dir);
    retained = keep;
    return result;
  } finally {
    if (!retained) await rm(dir, { recursive: true, force: true });
  }
}
/** Builds, installs and uploads: a large artifact on a slow link takes far longer than a lookup. */
export const LONG_RUN = 30 * 60000;
export function isolated(home: string, cwd = home, signal?: AbortSignal, timeoutMs = 240000) {
  return {
    replaceEnv: true,
    cwd,
    signal,
    timeoutMs,
    env: {
      HOME: home,
      PATH: process.env.PATH,
      LANG: "en_US.UTF-8",
      CI: "true",
      PIP_CONFIG_FILE: "/dev/null",
      UV_NO_CONFIG: "1",
      NPM_CONFIG_LOGS_MAX: "0",
      NPM_CONFIG_GLOBALCONFIG: join(home, "empty-global"),
      NPM_CONFIG_USERCONFIG: join(home, "empty-user"),
    },
  };
}
export async function command(
  ctx: ToolContext,
  cmd: string,
  args: string[],
  opts: ReturnType<typeof isolated>,
) {
  const r = await ctx.runner.run(cmd, args, opts);
  if (!ok(r))
    fail(
      cmd.split("/").pop() +
        " failed. Check tool installation, build prerequisites and package metadata locally. Provider output withheld.",
    );
}
export async function background(
  ctx: ToolContext,
  name: string,
  fn: (job: JobHandle) => Promise<ToolOutput>,
) {
  const r = await ctx.jobs.runWithDeadline(name, name, 60000, async (job) => {
    try {
      return await fn(job);
    } catch (e) {
      if (e instanceof ToolError) throw e;
      fail("Operation interrupted. Check release status before retrying.");
    }
  });
  return r.done ? r.value : detachedOutput(ctx, r.jobId, name);
}
