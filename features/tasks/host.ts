import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import type { HostHandlersFor } from "../../lib/contract-kit.js";
import { findTaktRoot, isAlive, jobStatus, nodeStep, runCommand, runCommandToFile, startJob, stopJob, taktCommand, taktStep, type HostContext } from "../../lib/host-lib.js";
import { processCommandLine, slashed } from "../../lib/process-command.mjs";
import { BRIDGE_SOURCE, bridgeEnv, parseBridgeOutput, runBridge } from "./bridge.js";
import type { DiffFiles, PrPreview, RequeueOptions, TaskBranch, TaskJob, TaskOrder, TaskResult, tasksHostMethods } from "./contract.js";
import { tr } from "../../lib/lang.js";

/** Runner jobs live under <dataDir>/runners/<hash(cwd)>/. */
const RUNNER_KIND = "runners";
/** Per-task action jobs live under <dataDir>/taskjobs/<hash(cwd, name)>/. */
const TASK_JOB_KIND = "taskjobs";
const JOB_LINES = 300;
const TRACE_LIMIT = 256 * 1024;

function failureText(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  const record = value as Record<string, unknown>;
  const text = typeof value === "string" ? value : String(record.error ?? record.message ?? record.reason ?? JSON.stringify(value));
  return text.split("\n").slice(0, 6).join("\n").slice(0, 600);
}

function numberOrNull(value: unknown): number | null {
  return typeof value === "number" ? value : null;
}

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

function resultOf(value: Partial<TaskResult> & { ok: boolean; message: string }, output: string): TaskResult {
  const extra = typeof value.output === "string" && value.output !== "" ? value.output : "";
  return { ok: value.ok, message: value.message, url: value.url ?? null, output: [extra, output].filter((part) => part !== "").join("\n") };
}

/** Run a bridge op that answers with a TaskResult; a TAKT refusal becomes `ok: false`. */
async function bridgeResult(context: HostContext, cwd: string, op: string, input: Record<string, unknown>): Promise<TaskResult> {
  try {
    const { value, output } = await runBridge<Partial<TaskResult> & { ok: boolean; message: string }>(context, cwd, op, input, { signal: context.signal });
    return resultOf(value, output);
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error), url: null, output: "" };
  }
}

function jobKey(cwd: string, name: string): string {
  return `${cwd}\0${name}`;
}

function toJob(context: HostContext, cwd: string, name: string): TaskJob {
  const status = jobStatus(context, TASK_JOB_KIND, jobKey(cwd, name), JOB_LINES);
  const { value, rest } = parseBridgeOutput(status.tail.join("\n"));
  let result: TaskResult | null = null;
  if (!status.running && value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    if (typeof record.__error === "string") result = { ok: false, message: record.__error, url: null, output: "" };
    else if (typeof record.ok === "boolean") result = resultOf({ ok: record.ok, message: String(record.message ?? ""), url: stringOrNull(record.url) }, "");
  }
  return { running: status.running, action: status.mode, startedAt: status.startedAt, exitCode: status.exitCode, output: rest, result };
}

function safeRunDir(base: string, runSlug: string): string | null {
  if (runSlug.includes("/") || runSlug.includes("\\") || runSlug.startsWith(".")) return null;
  const dir = resolve(base, ".takt", "runs", runSlug);
  return dir.startsWith(resolve(base, ".takt", "runs") + sep) ? dir : null;
}

/** The live holder of TAKT's project execution lock, if any (TAKT allows one run / watch per project). */
async function executionLock(cwd: string): Promise<{ kind: string; pid: number; holder: "daemon" | "run" | "watch" | "other"; command: string | null } | null> {
  const directory = join(cwd, ".takt", "execution.lock");
  let names: string[] = [];
  try {
    names = readdirSync(directory).filter((name) => name.startsWith("owner-") && name.endsWith(".json"));
  } catch {
    return null;
  }
  for (const name of names) {
    let owner: { pid?: unknown; kind?: unknown };
    try {
      owner = JSON.parse(readFileSync(join(directory, name), "utf8")) as typeof owner;
    } catch {
      // A record being written: not a holder yet.
      continue;
    }
    if (typeof owner.pid !== "number" || !isAlive(owner.pid)) continue;
    // ps on macOS / Linux, Win32_Process on Windows; "/" separators either way for the checks below.
    const command = await processCommandLine(owner.pid);
    const path = command === null ? "" : slashed(command);
    const holder = path.includes("worker-pool") || path.includes("/app/daemon") ? "daemon" : command && /\bwatch\b/.test(command) ? "watch" : command && /\brun\b/.test(command) ? "run" : "other";
    return { kind: String(owner.kind ?? "run"), pid: owner.pid, holder, command };
  }
  return null;
}

const lockHolder = (holder: string): string => ({ daemon: tr("TAKT の daemon（worker）", "TAKT daemon (worker)"), run: tr("別の takt run", "another takt run"), watch: tr("別の takt watch", "another takt watch"), other: tr("別の TAKT のプロセス", "another TAKT process") })[holder] ?? holder;

/** The runner's state, with the lock holder when it is not this runner. */
async function runnerState(context: HostContext, cwd: string) {
  const status = jobStatus(context, RUNNER_KIND, cwd);
  // Only a lock someone else holds is shown, so the holder is looked up only then.
  const lock = status.running ? null : await executionLock(cwd);
  return { ...status, lock };
}

export function tasksHostHandlers(): HostHandlersFor<typeof tasksHostMethods> {
  return {
    runner_status: ({ cwd }, context) => runnerState(context, cwd),
    runner_start: async ({ cwd, mode, ignoreExceed }, context) => {
      // TAKT runs one run / watch per project: say who holds it instead of starting one that exits at once.
      const current = jobStatus(context, RUNNER_KIND, cwd);
      if (current.running) return runnerState(context, cwd);
      const lock = await executionLock(cwd);
      if (lock) {
        throw new Error(
          tr(
            `${lockHolder(lock.holder)}がこのプロジェクトのタスクを実行中です（PID ${lock.pid}）。TAKT は1つのプロジェクトで run / watch を1つしか動かせません。${lock.holder === "daemon" ? "ゴールのタスクは daemon が実行するので、watch は要りません。" : ""}終わってから始めてください。`,
            `${lockHolder(lock.holder)} is running tasks for this project (PID ${lock.pid}). TAKT can run only one run / watch per project. ${lock.holder === "daemon" ? "Goal tasks are run by the daemon, so you do not need watch. " : ""}Start again after it finishes.`,
          ),
        );
      }
      // `takt run` / `takt watch`; on Windows the same command without a shell.
      const runner = mode === "run" && ignoreExceed ? ["run", "--ignore-exceed"] : [mode];
      startJob(context, {
        kind: RUNNER_KIND,
        key: cwd,
        mode,
        cwd,
        script: mode === "run" && ignoreExceed ? 'takt run --ignore-exceed' : 'takt "$1"',
        args: [mode],
        windows: () => ({ steps: [taktStep(runner)] }),
      });
      return runnerState(context, cwd);
    },
    runner_stop: async ({ cwd }, context) => ({ ...stopJob(context, RUNNER_KIND, cwd), lock: await executionLock(cwd) }),
    list_action: ({ cwd, action, branch }, context) => {
      const list = taktCommand("takt", ["list", "--non-interactive", "--action", action, "--branch", branch, ...(action === "delete" ? ["--yes"] : [])]);
      return runCommand(list.file, list.args, { cwd, signal: context.signal });
    },
    task_branches: async ({ cwd }, context) => {
      const list = taktCommand("takt", ["list", "--non-interactive", "--format", "json"]);
      const { stdout } = await runCommandToFile(context, list.file, list.args, { cwd, signal: context.signal });
      const text = stdout.trim();
      if (text === "") return { tasks: [] };
      const parsed = JSON.parse(text) as { tasks?: Array<Record<string, unknown>> };
      const tasks: TaskBranch[] = (parsed.tasks ?? []).map((task) => {
        const data = (task.data ?? {}) as Record<string, unknown>;
        return {
          name: String(task.name ?? ""),
          kind: String(task.kind ?? ""),
          branch: typeof task.branch === "string" ? task.branch : null,
          worktreePath: typeof task.worktreePath === "string" ? task.worktreePath : null,
          failure: failureText(task.failure),
          prUrl: stringOrNull(task.prUrl),
          issueNumber: numberOrNull(task.issueNumber),
          worktree: typeof data.worktree === "boolean" ? data.worktree : data.worktree === undefined ? null : true,
          baseBranch: stringOrNull(data.base_branch),
          workflow: stringOrNull(data.workflow),
          exceededMaxSteps: numberOrNull(task.exceededMaxSteps),
          exceededCurrentIteration: numberOrNull(task.exceededCurrentIteration),
        };
      });
      return { tasks };
    },

    task_action: ({ cwd, name, kind, action }, context) => bridgeResult(context, cwd, action, { name, kind }),

    requeue_options: async ({ cwd, name, workflow }, context): Promise<RequeueOptions> => {
      const { value } = await runBridge<RequeueOptions>(context, cwd, "requeue_options", { name, kind: "failed", ...(workflow ? { workflow } : {}) }, { signal: context.signal });
      return value;
    },
    requeue: ({ cwd, name, workflow, startOptionId, note }, context) =>
      bridgeResult(context, cwd, "requeue", { name, kind: "failed", startOptionId, ...(workflow ? { workflow } : {}), ...(note ? { note } : {}) }),
    instruct: ({ cwd, name, kind, instruction }, context) => bridgeResult(context, cwd, "instruct", { name, kind, instruction }),

    order_read: async ({ cwd, name, kind }, context): Promise<TaskOrder> => {
      const { value } = await runBridge<TaskOrder>(context, cwd, "order_read", { name, kind }, { signal: context.signal });
      return value;
    },
    order_write: ({ cwd, name, text }, context) => bridgeResult(context, cwd, "order_write", { name, kind: "pending", text }),

    diff_files: async ({ cwd, name, kind }, context): Promise<DiffFiles> => {
      const { value } = await runBridge<DiffFiles>(context, cwd, "diff_files", { name, kind }, { signal: context.signal, timeoutMs: 60_000 });
      return value;
    },
    diff_file: async ({ cwd, name, kind, path, uncommitted }, context) => {
      const { value } = await runBridge<{ patch: string; truncated: boolean }>(
        context,
        cwd,
        "diff_file",
        { name, kind, path, ...(uncommitted ? { uncommitted: true } : {}) },
        { signal: context.signal, timeoutMs: 60_000 },
      );
      return value;
    },

    run_trace: ({ cwd, runSlug, worktreePath }) => {
      // The run directory is in the checkout, or in the task's worktree when it ran there.
      for (const base of [worktreePath, cwd]) {
        if (!base) continue;
        const dir = safeRunDir(base, runSlug);
        const file = dir ? join(dir, "trace.md") : null;
        if (file && existsSync(file)) {
          const size = statSync(file).size;
          const text = readFileSync(file, "utf8");
          return { text: size > TRACE_LIMIT ? text.slice(-TRACE_LIMIT) : text, truncated: size > TRACE_LIMIT };
        }
      }
      return { text: null, truncated: false };
    },

    pr_preview: async ({ cwd, name, kind }, context): Promise<PrPreview> => {
      const { value } = await runBridge<PrPreview>(context, cwd, "pr_preview", { name, kind }, { signal: context.signal, timeoutMs: 90_000 });
      return value;
    },

    task_job_start: ({ cwd, name, kind, action, branch }, context) => {
      const root = findTaktRoot();
      if (action === "create_pr" || action === "pull") {
        if (!root) throw new Error(tr("takt が見つかりません（PATH を確認してください）", "takt not found (check your PATH)"));
        startJob(context, {
          kind: TASK_JOB_KIND,
          key: jobKey(cwd, name),
          mode: action,
          cwd,
          script: 'node --input-type=module -e "$1"',
          args: [BRIDGE_SOURCE],
          windows: () => ({ steps: [nodeStep(BRIDGE_SOURCE)] }),
          env: bridgeEnv(root, cwd, action, { name, kind }),
        });
      } else {
        if (!branch) throw new Error(tr("ブランチがありません", "No branch"));
        startJob(context, {
          kind: TASK_JOB_KIND,
          key: jobKey(cwd, name),
          mode: action,
          cwd,
          script: 'takt list --non-interactive --action "$1" --branch "$2"',
          args: [action, branch],
          windows: () => ({ steps: [taktStep(["list", "--non-interactive", "--action", action, "--branch", branch])] }),
        });
      }
      return toJob(context, cwd, name);
    },
    task_job_status: ({ cwd, name }, context) => toJob(context, cwd, name),
    task_job_stop: ({ cwd, name }, context) => {
      stopJob(context, TASK_JOB_KIND, jobKey(cwd, name));
      return toJob(context, cwd, name);
    },
  };
}
