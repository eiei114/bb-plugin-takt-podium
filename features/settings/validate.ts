// Validate parsed YAML with the installed TAKT's own schemas.
//
// The check runs in a short-lived Node process (features/update/takt-node.ts),
// so it always uses what is on disk now: after a TAKT update the host worker
// does not keep checking against the previous version's schema.
import { createHash } from "node:crypto";
import { findTaktRoot, installedTaktVersion } from "../../lib/host-lib.js";
import { parseJsonOutput, runTaktNode, VALIDATE_SCRIPT } from "../update/takt-node.js";

export type SchemaKind = "runtime" | "global" | "project";

export interface SchemaResult {
  ok: boolean;
  /** False when TAKT's schema could not be loaded; `ok` then only means "no objection". */
  loaded: boolean;
  error: string | null;
}

const memo = new Map<string, SchemaResult>();

export async function validateAgainstTakt(kind: SchemaKind, value: unknown): Promise<SchemaResult> {
  const root = findTaktRoot();
  if (!root) return { ok: true, loaded: false, error: "takt is not on PATH" };
  const body = JSON.stringify({ value });
  const key = `${root}|${installedTaktVersion(root)}|${kind}|${createHash("sha256").update(body).digest("hex")}`;
  const hit = memo.get(key);
  if (hit) return hit;
  const run = await runTaktNode(VALIDATE_SCRIPT, [kind], body, 30_000);
  const parsed = parseJsonOutput<SchemaResult>(run);
  const result: SchemaResult = parsed ?? { ok: true, loaded: false, error: run.error ?? (run.stderr.trim().split("\n").at(-1) || "no output") };
  if (result.loaded) {
    if (memo.size > 200) memo.clear();
    memo.set(key, result);
  }
  return result;
}
