// advisor (host side): start the review job, read its result against the
// current queue, and apply what the user accepts through the tasks bridge.
//
// Files under <dataDir>/advisor/<hash(cwd)>/:
//   result.json     written by the job (worker.ts)
//   requests.json   names asked for while the job runs; the job reviews them next
//   decisions.json  what the user did with each review (applied / dismissed);
//                   kept apart so the running job cannot overwrite it
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { parse as parseYaml } from "yaml";
import type { HostHandlersFor } from "../../lib/contract-kit.js";
import { findTaktRoot, hashKey, jobStatus, nodeStep, startJob, stopJob, type HostContext } from "../../lib/host-lib.js";
import { runBridge } from "../tasks/bridge.js";
import type { AdvisorResult, AdvisorState, AdvisorTask, advisorHostMethods } from "./contract.js";
import { ADVISOR_SOURCE } from "./worker.js";
import { lang, tr } from "../../lib/lang.js";

const KIND = "advisor";

type Json = Record<string, unknown>;

interface Decision {
  action: "applied" | "dismissed";
  /** The review acted on. */
  reviewFingerprint: string;
  /** The task right after the action (applying changes it). */
  resultFingerprint: string | null;
  at: string;
}

function dir(context: HostContext, cwd: string): string {
  const path = join(context.experimental_paths.dataDir, KIND, hashKey(cwd));
  mkdirSync(path, { recursive: true });
  return path;
}

function readJsonFile<T>(file: string): T | null {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as T;
  } catch {
    return null;
  }
}

function writeJsonFile(file: string, value: unknown): void {
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 1));
  renameSync(tmp, file);
}

/** Must match worker.ts. */
function fingerprint(instruction: string, workflow: string | null): string {
  return createHash("sha256").update(`${workflow ?? ""}\0${instruction}`).digest("hex").slice(0, 16);
}

interface QueueTask {
  name: string;
  fingerprint: string;
}

/** Pending tasks a person wrote, in queue order (same rule as worker.ts). */
function readQueue(cwd: string): QueueTask[] {
  const file = join(cwd, ".takt", "tasks.yaml");
  if (!existsSync(file)) return [];
  let parsed: unknown;
  try {
    parsed = parseYaml(readFileSync(file, "utf8"));
  } catch {
    return [];
  }
  const list = (parsed as { tasks?: unknown } | null)?.tasks;
  const queue: QueueTask[] = [];
  for (const item of Array.isArray(list) ? list : []) {
    const record = item as Json;
    if (typeof record.name !== "string") continue;
    if (record.status !== "pending" || record.deletion !== undefined || record.goal_id !== undefined) continue;
    if (record.merge_task === true || record.source === "pr_review" || record.caccia_execution_source !== undefined) continue;
    const instruction = instructionOf(cwd, record);
    if (instruction === null || instruction.trim() === "") continue;
    queue.push({ name: record.name, fingerprint: fingerprint(instruction, typeof record.workflow === "string" && record.workflow !== "" ? record.workflow : null) });
  }
  return queue;
}

function instructionOf(cwd: string, record: Json): string | null {
  const read = (file: string) => (existsSync(file) && statSync(file).isFile() ? readFileSync(file, "utf8") : null);
  if (typeof record.task_dir === "string") {
    const taskDir = resolve(cwd, record.task_dir);
    if (!taskDir.startsWith(resolve(cwd, ".takt", "tasks") + sep)) return null;
    return read(join(taskDir, "order.md"));
  }
  if (typeof record.content_file === "string") return read(resolve(cwd, record.content_file));
  return typeof record.content === "string" ? record.content : null;
}

function readDecisions(base: string): Record<string, Decision> {
  return readJsonFile<Record<string, Decision>>(join(base, "decisions.json")) ?? {};
}

function decide(context: HostContext, cwd: string, name: string, action: Decision["action"]): void {
  const base = dir(context, cwd);
  const result = readJsonFile<AdvisorResult>(join(base, "result.json"));
  const entry = result?.tasks.find((task) => task.name === name);
  if (!entry) return;
  const after = readQueue(cwd).find((task) => task.name === name)?.fingerprint ?? null;
  const decisions = readDecisions(base);
  decisions[name] = { action, reviewFingerprint: entry.fingerprint, resultFingerprint: after, at: new Date().toISOString() };
  writeJsonFile(join(base, "decisions.json"), decisions);
}

function state(context: HostContext, cwd: string): AdvisorState {
  const base = dir(context, cwd);
  const job = jobStatus(context, KIND, cwd, 30);
  const queue = readQueue(cwd);
  const current = new Map(queue.map((task) => [task.name, task.fingerprint]));
  const decisions = readDecisions(base);
  const raw = readJsonFile<AdvisorResult & { tasks: Array<Omit<AdvisorTask, "gone" | "stale">> }>(join(base, "result.json"));

  let result: AdvisorResult | null = null;
  if (raw && Array.isArray(raw.tasks)) {
    const interrupted = !job.running && (raw.phase === "analyzing" || raw.phase === "rewriting");
    result = {
      startedAt: raw.startedAt ?? null,
      updatedAt: raw.updatedAt ?? null,
      finishedAt: raw.finishedAt ?? null,
      phase: interrupted ? "failed" : raw.phase,
      provider: raw.provider ?? null,
      model: raw.model ?? null,
      error: interrupted ? (raw.error ?? tr("見直しが途中で止まりました", "The review stopped partway")) : (raw.error ?? null),
      notes: Array.isArray(raw.notes) ? raw.notes : [],
      order: Array.isArray(raw.order) ? raw.order : null,
      tasks: raw.tasks.map((task) => {
        const decision = decisions[task.name];
        const acted = decision && decision.reviewFingerprint === task.fingerprint ? decision : null;
        const now = current.get(task.name);
        const status = interrupted && task.status !== "done" ? "error" : task.status;
        return {
          ...task,
          status,
          error: interrupted && task.status !== "done" ? (task.error ?? tr("見直しが途中で止まりました", "The review stopped partway")) : task.error,
          applied: acted?.action === "applied",
          dismissed: acted?.action === "dismissed",
          gone: now === undefined,
          // Changed since the review, other than by applying it.
          stale: now !== undefined && now !== task.fingerprint && !(acted && acted.resultFingerprint === now),
        };
      }),
    };
    // The recommended order is moot once the queue already runs that way.
    const pendingOrder = queue.map((task) => task.name);
    if (result.order) {
      const ordered = pendingOrder.filter((name) => result!.order!.includes(name));
      const wanted = result.order.filter((name) => pendingOrder.includes(name));
      if (wanted.length < 2 || wanted.every((name, index) => ordered[index] === name)) result.order = null;
    }
  }

  const reviewed = new Set(
    (result?.tasks ?? []).filter((task) => !task.gone && !task.stale && task.status !== "error").map((task) => task.name),
  );
  return {
    running: job.running,
    result,
    unreviewed: queue.map((task) => task.name).filter((name) => !reviewed.has(name)),
    pending: queue.map((task) => task.name),
    log: !job.running && result?.phase === "failed" ? job.tail.slice(-12) : [],
  };
}

function start(context: HostContext, cwd: string, names: string[] | null): { started: boolean; queued: boolean; message: string } {
  const base = dir(context, cwd);
  if (jobStatus(context, KIND, cwd, 1).running) {
    const file = join(base, "requests.json");
    const requested = readJsonFile<string[]>(file) ?? [];
    writeJsonFile(file, Array.from(new Set([...requested, ...(names && names.length > 0 ? names : ["*"])])));
    return { started: false, queued: true, message: tr("見直し中です。終わりしだい、続けて見直します", "A review is running. It will review again as soon as it finishes") };
  }
  const root = findTaktRoot();
  if (!root) throw new Error(tr("takt が見つかりません（PATH を確認してください）", "takt not found (check your PATH)"));
  if (readQueue(cwd).length === 0) return { started: false, queued: false, message: tr("見直す対象の待機中タスクがありません", "No pending tasks to review") };
  startJob(context, {
    kind: KIND,
    key: cwd,
    mode: "advise",
    cwd,
    script: 'exec node --input-type=module -e "$1"',
    args: [ADVISOR_SOURCE],
    windows: () => ({ steps: [nodeStep(ADVISOR_SOURCE)] }),
    env: { BB_TAKT_ROOT: root, BB_TAKT_INPUT: JSON.stringify({ uiLang: lang(), cwd, names: names ?? [], out: join(base, "result.json") }) },
  });
  return { started: true, queued: false, message: tr("見直しを始めました", "Review started") };
}

async function bridgeAction(context: HostContext, cwd: string, op: string, input: Json, signal: AbortSignal): Promise<{ ok: boolean; message: string }> {
  const { value } = await runBridge<{ ok: boolean; message: string }>(context, cwd, op, input, { signal });
  return { ok: value.ok, message: value.message };
}

export function advisorHostHandlers(): HostHandlersFor<typeof advisorHostMethods> {
  return {
    advisor_state: ({ cwd }, context) => state(context, cwd),
    advisor_start: ({ cwd, names }, context) => start(context, cwd, names),
    advisor_stop: ({ cwd }, context) => {
      const job = stopJob(context, KIND, cwd);
      return { ok: true, message: job.running ? tr("止めています…", "Stopping…") : tr("止めました", "Stopped") };
    },
    advisor_apply: async ({ cwd, name, instruction, workflow }, context) => {
      if (instruction === null && workflow === null) return { ok: false, message: tr("適用するものがありません", "Nothing to apply") };
      const result = await bridgeAction(context, cwd, "pending_update", { name, instruction, workflow }, context.signal);
      if (result.ok) decide(context, cwd, name, "applied");
      return result;
    },
    advisor_split: async ({ cwd, name, parts, workflow }, context) => {
      const result = await bridgeAction(context, cwd, "pending_split", { name, parts, workflow }, context.signal);
      if (result.ok) decide(context, cwd, name, "applied");
      return result;
    },
    advisor_reorder: ({ cwd, order }, context) => bridgeAction(context, cwd, "pending_reorder", { order }, context.signal),
    advisor_dismiss: ({ cwd, name }, context) => {
      decide(context, cwd, name, "dismissed");
      return { ok: true, message: tr("この推奨を閉じました", "Dismissed this recommendation") };
    },
  };
}
