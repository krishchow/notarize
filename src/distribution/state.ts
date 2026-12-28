import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ToolContext } from "../tools/types";
import { digest } from "./manifest";

import { fail, normalize, type RegistryId } from "./registry";
export function stageId(raw: unknown) {
  if (typeof raw !== "string" || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(raw))
    fail("Missing stage ID. Check npm_registry action=stages before retrying.");
  return raw;
}
export function release(
  ctx: ToolContext,
  id: RegistryId,
  name: string,
  version: string,
  destination?: string,
) {
  if (id !== "npm") name = normalize(name);
  const dir = join(ctx.jobs.stateDir ?? join(ctx.platform.homeDir, ".notarize"), "releases");
  const file = join(dir, digest(JSON.stringify([destination ?? id, name, version])) + ".json");
  const saved = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
  return {
    hashes: saved.hashes as string[] | undefined,
    stage: saved.stage ? stageId(saved.stage) : undefined,
    status: saved.status as string | undefined,
    /** When the record was last written; absent on records from before it was tracked. */
    at: saved.at as string | undefined,
    save(status: string, hashes: string[], stage?: string) {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const temp = file + "." + randomUUID();
      const at = ctx.now().toISOString();
      writeFileSync(temp, JSON.stringify({ id, name, version, status, hashes, stage, at }), {
        mode: 0o600,
        flag: "wx",
      });
      renameSync(temp, file);
    },
  };
}
