import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, statSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import type { HostHandlersFor } from "../../lib/contract-kit.js";
import { callTaktJson, isAlive, jobLog, jobStatus, stripAnsi, type HostContext } from "../../lib/host-lib.js";
import type { LiveSnapshot, LiveTail, RunUsageData, SnapshotTask, TailLine, liveHostMethods } from "./contract.js";
import { tr } from "../../lib/lang.js";

type Json = Record<string, unknown>;

/** Must match features/tasks/host.ts (the runner's job directory kind). */
const RUNNER_KIND = "runners";
const TAIL_FIRST_BYTES = 64 * 1024;
const TAIL_MAX_BYTES = 256 * 1024;
const SLUG = /^[A-Za-z0-9._-]+$/;

function text(value: unknown): string | null {
  if (typeof value === "string") return value === "" ? null : value;
  if (value instanceof Date) return value.toISOString();
  return null;
}

function readJson(file: string): Json | null {
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as unknown;
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Json) : null;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// tasks.yaml

interface RawTask {
  name: string;
  status: string;
  runSlug: string | null;
  workflow: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string | null;
  ownerPid: number | null;
  worktreePath: string | null;
}

const tasksCache = new Map<string, { mtimeMs: number; size: number; tasks: RawTask[] }>();

function readTasks(cwd: string): RawTask[] | null {
  const file = join(cwd, ".takt", "tasks.yaml");
  let stat;
  try {
    stat = statSync(file);
  } catch {
    tasksCache.delete(cwd);
    return null;
  }
  const cached = tasksCache.get(cwd);
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) return cached.tasks;
  let parsed: unknown;
  try {
    parsed = parseYaml(readFileSync(file, "utf8"));
  } catch {
    return cached?.tasks ?? [];
  }
  const list = (parsed as { tasks?: unknown } | null)?.tasks;
  const tasks: RawTask[] = [];
  for (const item of Array.isArray(list) ? list : []) {
    const task = item as Json;
    const name = text(task.name) ?? text(task.slug);
    if (!name) continue;
    tasks.push({
      name,
      status: text(task.status) ?? "pending",
      runSlug: text(task.run_slug),
      workflow: text(task.workflow),
      startedAt: text(task.started_at),
      finishedAt: text(task.completed_at),
      createdAt: text(task.created_at),
      ownerPid: typeof task.owner_pid === "number" ? task.owner_pid : null,
      worktreePath: text(task.worktree_path),
    });
  }
  tasksCache.set(cwd, { mtimeMs: stat.mtimeMs, size: stat.size, tasks });
  return tasks;
}

/** The run's directory: in the checkout, or in the task's worktree clone. */
function locateRunDir(cwd: string, runSlug: string): string | null {
  if (!SLUG.test(runSlug)) return null;
  const direct = join(cwd, ".takt", "runs", runSlug);
  if (existsSync(direct)) return direct;
  const task = readTasks(cwd)?.find((candidate) => candidate.runSlug === runSlug);
  if (task?.worktreePath) {
    const inClone = join(task.worktreePath, ".takt", "runs", runSlug);
    if (existsSync(inClone)) return inClone;
  }
  return null;
}

function snapshot(cwd: string, context: Parameters<typeof jobStatus>[0]): LiveSnapshot {
  const raw = readTasks(cwd);
  const job = jobStatus(context, RUNNER_KIND, cwd, 1);
  const runner = { running: job.running, mode: job.mode };
  if (raw === null) return { present: false, tasks: [], runner };
  const tasks: SnapshotTask[] = raw.map((task) => {
    const stale = task.status === "running" && task.ownerPid !== null && !isAlive(task.ownerPid);
    let currentStep: string | null = null;
    if (task.status === "running" && !stale && task.runSlug) {
      const dir = locateRunDir(cwd, task.runSlug);
      currentStep = dir ? text(readJson(join(dir, "meta.json"))?.currentStep) : null;
    }
    return {
      name: task.name,
      status: task.status,
      runSlug: task.runSlug,
      workflow: task.workflow,
      currentStep,
      startedAt: task.startedAt,
      finishedAt: task.finishedAt,
      createdAt: task.createdAt,
      stale,
    };
  });
  return { present: true, tasks, runner };
}

// ---------------------------------------------------------------------------
// Live tail

const maxStepsCache = new Map<string, { at: number; value: number | null }>();

/** `max_steps` of the workflow file, found through takt-mcp; null when unknown. */
async function maxStepsOf(cwd: string, workflow: string | null, signal: AbortSignal): Promise<number | null> {
  if (!workflow) return null;
  const key = `${cwd}\0${workflow}`;
  const cached = maxStepsCache.get(key);
  if (cached && Date.now() - cached.at < 5 * 60_000) return cached.value;
  let value: number | null = null;
  try {
    const info = await callTaktJson<{ path?: string }>(cwd, "takt_get_workflow", { workflow, limit: 1 }, signal);
    if (info.path) {
      const definition = parseYaml(readFileSync(info.path, "utf8")) as { max_steps?: unknown } | null;
      const max = definition?.max_steps;
      value = typeof max === "number" && Number.isFinite(max) && max > 0 ? max : null;
    }
  } catch {
    value = null;
  }
  maxStepsCache.set(key, { at: Date.now(), value });
  return value;
}

function numberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function oneLine(value: unknown, limit: number): string {
  const raw = typeof value === "string" ? value : JSON.stringify(value) ?? "";
  const flat = raw.replace(/\s+/g, " ").trim();
  return flat.length > limit ? `${flat.slice(0, limit)}…` : flat;
}

function toolSummary(input: unknown): string {
  if (input !== null && typeof input === "object") {
    const record = input as Json;
    for (const key of ["command", "file_path", "path", "pattern", "query", "url", "description"]) {
      if (typeof record[key] === "string" && record[key] !== "") return oneLine(record[key], 220);
    }
  }
  return oneLine(input, 220);
}

function resultSummary(data: Json): string {
  const content = data.content ?? data.output ?? data.result;
  const prefix = data.isError === true ? tr("エラー: ", "Error: ") : "";
  // Large results are stored as chunks; only their size is in this record.
  if (content !== null && typeof content === "object" && !Array.isArray(content) && typeof (content as Json).characters === "number") {
    return tr(`${prefix}出力 ${(content as Json).characters} 文字`, `${prefix}Output: ${(content as Json).characters} characters`);
  }
  if (Array.isArray(content)) {
    return prefix + oneLine(content.map((part) => (part !== null && typeof part === "object" ? String((part as Json).text ?? "") : String(part))).join(" "), 160);
  }
  return prefix + oneLine(content ?? "", 160);
}

function mapLine(line: string): TailLine | null {
  let record: Json;
  try {
    record = JSON.parse(line) as Json;
  } catch {
    return null;
  }
  if (record.kind === "instruction") return { kind: "info", text: tr("指示を送りました", "Sent an instruction") };
  if (record.kind === "attempt_result") return { kind: "info", text: tr(`応答を受け取りました（${String(record.status ?? "done")}）`, `Received a response (${String(record.status ?? "done")})`) };
  if (record.kind !== "provider_event") return null;
  const event = record.event as Json | undefined;
  const data = (event?.data ?? {}) as Json;
  switch (event?.type) {
    case "init":
      return { kind: "info", text: tr(`セッション開始${typeof data.model === "string" ? `（${data.model}）` : ""}`, `Session started${typeof data.model === "string" ? ` (${data.model})` : ""}`) };
    case "text":
      return typeof data.text === "string" && data.text.trim() !== "" ? { kind: "text", text: data.text.trim().slice(0, 4000) } : null;
    case "tool_use":
      return { kind: "tool", text: `${String(data.tool ?? "tool")}  ${toolSummary(data.input)}` };
    case "tool_result": {
      const summary = resultSummary(data);
      return summary === "" ? null : { kind: "result", text: summary };
    }
    case "result":
      return { kind: "info", text: data.success === false ? tr("応答に失敗しました", "The response failed") : tr("応答が完了しました", "The response finished") };
    default:
      return null;
  }
}

const OUTPUT_FILE = /^(.*)-\d+-[0-9a-f-]{36}\.jsonl$/;

function newestOutput(dir: string): { name: string; mtimeMs: number; size: number } | null {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return null;
  }
  let best: { name: string; mtimeMs: number; size: number } | null = null;
  for (const name of entries) {
    if (!name.endsWith(".jsonl")) continue;
    try {
      const stat = statSync(join(dir, name));
      if (best === null || stat.mtimeMs > best.mtimeMs) best = { name, mtimeMs: stat.mtimeMs, size: stat.size };
    } catch {
      // Removed between listing and stat.
    }
  }
  return best;
}

// The runner's log (`takt run` / `takt watch` started from the page) streams
// every task's provider output as it happens, prefixed per task:
//   [<label>] === Task: <name> ===
//   [<label>][<step>](<iteration>/<max>)(<n>) <text>
// TAKT writes a step's own output file only when the step ends, so while a
// task runs under the page's runner this is the live source.
const RUNNER_SCAN_BYTES = 16 * 1024 * 1024;
const RUNNER_PREFIX = /^\[([^\]]+)\](?:\[([^\]]+)\]\(\d+\/\d+\)\(\d+\))?\s?(.*)$/;
const RUNNER_KEY = "runner|";

function readRange(file: string, start: number, length: number): Buffer {
  if (length <= 0) return Buffer.alloc(0);
  const fd = openSync(file, "r");
  try {
    const buffer = Buffer.alloc(length);
    const read = readSync(fd, buffer, 0, length, start);
    return buffer.subarray(0, read);
  } finally {
    closeSync(fd);
  }
}

function wholeLines(chunk: Buffer): Buffer {
  const lastNewline = chunk.lastIndexOf(0x0a);
  return lastNewline < 0 ? Buffer.alloc(0) : chunk.subarray(0, lastNewline + 1);
}

/** Map the task's runner lines; consecutive agent text becomes one row. */
function mapRunnerLines(body: string, label: string, previousStep: string | null): { lines: TailLine[]; step: string | null } {
  const lines: TailLine[] = [];
  let step = previousStep;
  let text: string[] = [];
  const flush = () => {
    const joined = text.join("\n").trim();
    if (joined !== "") lines.push({ kind: "text", text: joined.slice(0, 4000) });
    text = [];
  };
  for (const raw of body.split("\n")) {
    const match = RUNNER_PREFIX.exec(stripAnsi(raw).replace(/\r$/, ""));
    if (!match || match[1] !== label) continue;
    const lineStep = match[2] ?? null;
    const rest = match[3] ?? "";
    if (lineStep === null) {
      // Task-level line (=== Running Workflow ===, results).
      flush();
      const plain = rest.replace(/^=+\s*|\s*=+$/g, "").trim();
      if (plain !== "" && !plain.startsWith("Task: ")) lines.push({ kind: "info", text: oneLine(plain, 200) });
      continue;
    }
    if (lineStep !== step) {
      flush();
      if (step !== null) lines.push({ kind: "info", text: `── ${lineStep} ──` });
      step = lineStep;
    }
    if (rest.startsWith("[tool] ")) {
      flush();
      lines.push({ kind: "tool", text: oneLine(rest.slice(7).replace(/\s*\[running @\d+\]$/, ""), 200) });
    } else if (/^\s+[✓✗]/.test(rest)) {
      flush();
      lines.push({ kind: "result", text: oneLine(rest.trim().replace(/\s*\[(success|error|failed)\]$/, ""), 160) });
    } else if (/^\s+│/.test(rest) || /^\s*\[output truncated/.test(rest)) {
      // Tool output body: the result line above already summarizes it.
    } else if (/^\[(INFO|WARN|ERROR)\] /.test(rest)) {
      flush();
      lines.push({ kind: "info", text: oneLine(rest.replace(/^\[INFO\] /, ""), 200) });
    } else if (rest.trim() === "thinking:") {
      flush();
    } else {
      text.push(rest);
    }
  }
  flush();
  return { lines, step };
}

/** The task's part of the page runner's log, or null when the runner never ran it. */
function runnerTail(
  context: HostContext,
  input: { cwd: string; runSlug: string; file: string | null; offset: number; step?: string | null },
): { file: string; offset: number; reset: boolean; step: string | null; idleSeconds: number; lines: TailLine[] } | null {
  const job = jobLog(context, RUNNER_KIND, input.cwd);
  if (!job) return null;
  let size: number;
  let mtimeMs: number;
  try {
    ({ size, mtimeMs } = statSync(job.logFile));
  } catch {
    return null;
  }
  const keyPrefix = `${RUNNER_KEY}${job.startedAt}|`;
  let label: string | null = null;
  let start = 0;
  let reset = true;
  if (input.file?.startsWith(keyPrefix) && input.offset <= size) {
    label = input.file.slice(keyPrefix.length);
    start = input.offset;
    reset = false;
  } else {
    const name = readTasks(input.cwd)?.find((task) => task.runSlug === input.runSlug)?.name;
    if (!name) return null;
    const scanStart = Math.max(0, size - RUNNER_SCAN_BYTES);
    const scanned = wholeLines(readRange(job.logFile, scanStart, size - scanStart)).toString("utf8");
    const header = ` === Task: ${name} ===`;
    const headerAt = scanned.lastIndexOf(header);
    if (headerAt < 0) return null;
    const lineStart = scanned.lastIndexOf("\n", headerAt) + 1;
    const match = RUNNER_PREFIX.exec(stripAnsi(scanned.slice(lineStart, headerAt + header.length)));
    if (!match) return null;
    label = match[1] ?? null;
    if (!label) return null;
    // Start at the task's header, or the last TAIL_FIRST_BYTES of the log.
    const headerByte = scanStart + Buffer.byteLength(scanned.slice(0, lineStart), "utf8");
    start = Math.max(headerByte, size - TAIL_FIRST_BYTES);
  }
  const chunk = wholeLines(readRange(job.logFile, start, Math.min(size - start, TAIL_MAX_BYTES)));
  let body = chunk.toString("utf8");
  const nextOffset = start + chunk.length;
  if (reset && start > 0) {
    const firstBreak = body.indexOf("\n");
    // Keep the first line when it is the task's header line itself.
    if (!stripAnsi(body.slice(0, firstBreak)).includes("=== Task: ")) body = firstBreak < 0 ? "" : body.slice(firstBreak + 1);
  }
  const mapped = mapRunnerLines(body, label, reset ? null : input.step ?? null);
  return {
    file: `${keyPrefix}${label}`,
    offset: nextOffset,
    reset,
    step: mapped.step,
    idleSeconds: Math.max(0, Math.round((Date.now() - mtimeMs) / 1000)),
    lines: mapped.lines,
  };
}

async function liveTail(
  input: { cwd: string; runSlug: string; file: string | null; offset: number; step?: string | null },
  context: HostContext,
): Promise<LiveTail> {
  const signal = context.signal;
  const empty: LiveTail = {
    found: false,
    progress: { status: null, workflow: null, currentStep: null, currentIteration: null, maxSteps: null, phase: null, updatedAt: null },
    file: null,
    step: null,
    offset: 0,
    reset: false,
    idleSeconds: null,
    lines: [],
  };
  const runDir = locateRunDir(input.cwd, input.runSlug);
  if (!runDir) return empty;
  const meta = readJson(join(runDir, "meta.json")) ?? {};
  const workflow = text(meta.workflow);
  const progress = {
    status: text(meta.status),
    workflow,
    currentStep: text(meta.currentStep),
    currentIteration: numberOrNull(meta.currentIteration),
    maxSteps: await maxStepsOf(input.cwd, workflow, signal),
    phase: numberOrNull(meta.phase),
    updatedAt: text(meta.updatedAt),
  };
  const fromRunner = runnerTail(context, input);
  if (fromRunner) return { found: true, progress, ...fromRunner };

  const outputDir = join(runDir, "logs", "phase1-execution");
  const newest = newestOutput(outputDir);
  if (!newest) return { ...empty, found: true, progress };

  const step = OUTPUT_FILE.exec(newest.name)?.[1] ?? null;
  const sameFile = input.file === newest.name && input.offset <= newest.size;
  const start = sameFile ? input.offset : Math.max(0, newest.size - TAIL_FIRST_BYTES);
  const reset = !sameFile;
  const length = Math.min(newest.size - start, TAIL_MAX_BYTES);
  let chunk = Buffer.alloc(0);
  if (length > 0) {
    const fd = openSync(join(outputDir, newest.name), "r");
    try {
      const buffer = Buffer.alloc(length);
      const read = readSync(fd, buffer, 0, length, start);
      chunk = buffer.subarray(0, read);
    } finally {
      closeSync(fd);
    }
  }
  // Keep whole lines only; the unfinished tail is read next time.
  const lastNewline = chunk.lastIndexOf(0x0a);
  chunk = lastNewline < 0 ? Buffer.alloc(0) : chunk.subarray(0, lastNewline + 1);
  let body = chunk.toString("utf8");
  if (reset && start > 0) {
    // Started mid-file: drop the cut first line.
    const firstBreak = body.indexOf("\n");
    body = firstBreak < 0 ? "" : body.slice(firstBreak + 1);
  }
  const nextOffset = start + chunk.length;
  const lines: TailLine[] = [];
  for (const line of body.split("\n")) {
    if (line.trim() === "") continue;
    const mapped = mapLine(line);
    if (mapped) lines.push(mapped);
  }
  return {
    found: true,
    progress,
    file: newest.name,
    step,
    offset: nextOffset,
    reset,
    idleSeconds: Math.max(0, Math.round((Date.now() - newest.mtimeMs) / 1000)),
    lines,
  };
}

// ---------------------------------------------------------------------------
// Usage

interface Bucket {
  step: string;
  model: string;
  input: number;
  output: number;
  cached: number;
  cost: number | null;
  calls: number | null;
}

function bucketOf(map: Map<string, Bucket>, step: string, model: string): Bucket {
  const key = `${step}\0${model}`;
  let bucket = map.get(key);
  if (!bucket) {
    bucket = { step, model, input: 0, output: 0, cached: 0, cost: null, calls: null };
    map.set(key, bucket);
  }
  return bucket;
}

function usageResult(source: RunUsageData["source"], buckets: Map<string, Bucket>, missingCalls: number): RunUsageData {
  const rows = [...buckets.values()];
  const costs = rows.filter((row) => row.cost !== null);
  return {
    recorded: rows.length > 0,
    source: rows.length > 0 ? source : null,
    totals: {
      inputTokens: rows.reduce((sum, row) => sum + row.input, 0),
      outputTokens: rows.reduce((sum, row) => sum + row.output, 0),
      cachedInputTokens: rows.reduce((sum, row) => sum + row.cached, 0),
      costUsd: costs.length > 0 ? costs.reduce((sum, row) => sum + (row.cost ?? 0), 0) : null,
    },
    byStep: rows.map((row) => ({
      step: row.step,
      model: row.model,
      calls: row.calls,
      inputTokens: row.input,
      outputTokens: row.output,
      cachedInputTokens: row.cached,
      costUsd: row.cost,
    })),
    missingCalls,
  };
}

function usageFromMonitor(file: string): RunUsageData | null {
  const monitor = readJson(file);
  if (!monitor || !Array.isArray(monitor.scopeMetrics)) return null;
  const buckets = new Map<string, Bucket>();
  for (const scope of monitor.scopeMetrics as Json[]) {
    for (const metric of (Array.isArray(scope.metrics) ? scope.metrics : []) as Json[]) {
      const name = String(metric.name ?? "");
      if (!name.startsWith("takt.token.")) continue;
      for (const point of (Array.isArray(metric.points) ? metric.points : []) as Json[]) {
        const value = numberOrNull(point.value);
        if (value === null) continue;
        const attributes = (point.attributes ?? {}) as Json;
        const bucket = bucketOf(buckets, String(attributes["takt.step.name"] ?? "-"), String(attributes["takt.model.name"] ?? "-"));
        if (name === "takt.token.input_tokens") bucket.input += value;
        else if (name === "takt.token.output_tokens") bucket.output += value;
        else if (name === "takt.token.cached_input_tokens") bucket.cached += value;
        else if (name === "takt.token.estimated_cost_usd") bucket.cost = (bucket.cost ?? 0) + value;
      }
    }
  }
  return usageResult("monitor", buckets, 0);
}

function usageFromEvents(files: string[], source: "usage-events-phase" | "usage-events"): RunUsageData {
  const buckets = new Map<string, Bucket>();
  let missing = 0;
  for (const file of files) {
    let content: string;
    try {
      content = readFileSync(file, "utf8");
    } catch {
      continue;
    }
    for (const line of content.split("\n")) {
      if (line.trim() === "") continue;
      let record: Json;
      try {
        record = JSON.parse(line) as Json;
      } catch {
        continue;
      }
      if (record.usage_missing === true) {
        missing += 1;
        continue;
      }
      const usage = (record.usage ?? {}) as Json;
      const bucket = bucketOf(buckets, String(record.step ?? "-"), String(record.provider_model ?? "-"));
      bucket.input += numberOrNull(usage.input_tokens) ?? 0;
      bucket.output += numberOrNull(usage.output_tokens) ?? 0;
      bucket.cached += numberOrNull(usage.cached_input_tokens) ?? numberOrNull(usage.cache_read_input_tokens) ?? 0;
      bucket.calls = (bucket.calls ?? 0) + 1;
    }
  }
  return usageResult(source, buckets, missing);
}

function runUsage(cwd: string, runSlug: string): RunUsageData {
  const none = usageResult(null, new Map(), 0);
  const runDir = locateRunDir(cwd, runSlug);
  if (!runDir) return none;
  const fromMonitor = usageFromMonitor(join(runDir, "monitor.json"));
  // The monitor has cost; phase events add per-call detail. Prefer the monitor when it has tokens.
  if (fromMonitor?.recorded) return fromMonitor;
  const logs = join(runDir, "logs");
  let names: string[] = [];
  try {
    names = readdirSync(logs);
  } catch {
    return none;
  }
  const phase = names.filter((name) => name.endsWith("-usage-events.phase.jsonl")).map((name) => join(logs, name));
  if (phase.length > 0) {
    const result = usageFromEvents(phase, "usage-events-phase");
    if (result.recorded || result.missingCalls > 0) return result;
  }
  const plain = names.filter((name) => name.endsWith("-usage-events.jsonl")).map((name) => join(logs, name));
  return plain.length > 0 ? usageFromEvents(plain, "usage-events") : none;
}

export function liveHostHandlers(): HostHandlersFor<typeof liveHostMethods> {
  return {
    live_snapshot: ({ cwd }, context) => snapshot(cwd, context),
    live_tail: (input, context) => liveTail(input, context),
    run_usage: ({ cwd, runSlug }) => runUsage(cwd, runSlug),
  };
}
