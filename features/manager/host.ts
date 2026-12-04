import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import type { HostHandlersFor } from "../../lib/contract-kit.js";
import { childEnv, isAlive, jobStatus, runCommand, startJob, stopJob, stripAnsi, taktCommand, taktStep, type HostContext } from "../../lib/host-lib.js";
import { findExecutable } from "../../lib/find-executable.mjs";
import { processCommandLine } from "../../lib/process-command.mjs";
import type { DaemonStatus, PrFlow, PrItem, managerHostMethods } from "./contract.js";
import { tr } from "../../lib/lang.js";

/** Job records live under <dataDir>/<kind>/<hash(key)>/. */
const DAEMON_KIND = "manager-daemon";
const PR_KIND = "pr-flows";

// ---------------------------------------------------------------------------
// Daemon. TAKT keeps one daemon per config dir; `takt daemon` has no status
// command, so read the owner file it writes (daemon.json) and check the pid.

function configDir(): string {
  return process.env.TAKT_CONFIG_DIR && process.env.TAKT_CONFIG_DIR !== "" ? process.env.TAKT_CONFIG_DIR : join(homedir(), ".takt");
}

/** The pid's command line ("" when it cannot be read): ps on macOS / Linux, Win32_Process on Windows. */
async function psCommand(pid: number): Promise<string> {
  return (await processCommandLine(pid, { env: childEnv() })) ?? "";
}

async function daemonStatus(context: HostContext): Promise<DaemonStatus> {
  const job = jobStatus(context, DAEMON_KIND, "global", 20);
  const base: DaemonStatus = { running: false, resident: false, pid: null, version: null, startedAt: null, log: job.tail };
  const file = join(configDir(), "daemon.json");
  if (!existsSync(file)) return base;
  let owner: { pid?: number; version?: string; resident?: boolean; identity?: { startTime?: string } };
  try {
    owner = JSON.parse(readFileSync(file, "utf8")) as typeof owner;
  } catch {
    return base;
  }
  if (typeof owner.pid !== "number" || !isAlive(owner.pid)) return base;
  // Guard against a reused pid: the daemon's command line names its entry file.
  if (!(await psCommand(owner.pid)).includes("daemon")) return base;
  const epoch = Number(/(\d{9,11})$/.exec(owner.identity?.startTime ?? "")?.[1]);
  return {
    running: true,
    resident: owner.resident === true,
    pid: owner.pid,
    version: owner.version ?? null,
    startedAt: Number.isFinite(epoch) && epoch > 1e9 ? new Date(epoch * 1000).toISOString() : null,
    log: job.tail,
  };
}

// ---------------------------------------------------------------------------
// gh

function exec(command: string, args: string[], options: { cwd?: string; env?: NodeJS.ProcessEnv; signal?: AbortSignal; timeout?: number }): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = execFile(
      command,
      args,
      { cwd: options.cwd, env: options.env ?? childEnv(), timeout: options.timeout ?? 30_000, maxBuffer: 16 * 1024 * 1024, ...(options.signal ? { signal: options.signal } : {}) },
      (error, stdout, stderr) => {
        const code = error ? (typeof (error as { code?: unknown }).code === "number" ? ((error as { code: number }).code) : 1) : 0;
        resolve({ code, stdout, stderr: error && stderr === "" ? error.message : stderr });
      },
    );
    child.stdin?.end();
  });
}

/** Find gh: the host worker's PATH may lack mise shims or Homebrew. */
async function findGh(): Promise<string | null> {
  const onPath = findExecutable("gh");
  if (onPath !== null) return onPath;
  const home = homedir();
  const candidates = [
    join(home, "scoop", "shims", "gh.exe"),
    process.env.ProgramFiles ? join(process.env.ProgramFiles, "GitHub CLI", "gh.exe") : "",
    process.env["ProgramFiles(x86)"] ? join(process.env["ProgramFiles(x86)"], "GitHub CLI", "gh.exe") : "",
    process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, "GitHubCLI", "bin", "gh.exe") : "",
    join(home, ".local/share/mise/shims/gh"),
    "/opt/homebrew/bin/gh",
    "/usr/local/bin/gh",
    join(home, ".local/bin/gh"),
  ].filter((candidate) => candidate !== "");
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

function withGhOnPath(gh: string): NodeJS.ProcessEnv {
  const env = childEnv();
  env.PATH = `${dirname(gh)}${delimiter}${env.PATH ?? ""}`;
  return env;
}

function summarizeChecks(rollup: unknown): PrItem["checks"] {
  if (!Array.isArray(rollup) || rollup.length === 0) return "none";
  let pending = false;
  for (const entry of rollup as Array<Record<string, unknown>>) {
    const conclusion = String(entry.conclusion ?? "");
    const state = String(entry.state ?? "");
    if (["FAILURE", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE"].includes(conclusion) || ["FAILURE", "ERROR"].includes(state)) return "failure";
    if ((entry.status !== undefined && entry.status !== "COMPLETED") || ["PENDING", "EXPECTED"].includes(state)) pending = true;
  }
  return pending ? "pending" : "success";
}

/** The signed-in gh user, looked up once. */
let me: string | null | undefined;

function coderabbitState(reviews: unknown): PrItem["coderabbit"] {
  const list = Array.isArray(reviews) ? (reviews as Array<{ author?: { login?: string }; state?: string }>) : [];
  const review = list.filter((entry) => /coderabbit/i.test(entry.author?.login ?? "")).at(-1);
  if (!review) return null;
  return review.state === "CHANGES_REQUESTED" ? "changes" : review.state === "APPROVED" ? "approved" : "commented";
}

async function prList(cwd: string, signal: AbortSignal): Promise<{ prs: PrItem[]; error: string | null }> {
  const gh = await findGh();
  if (gh === null) return { prs: [], error: tr("gh（GitHub CLI）が見つかりません。インストールして gh auth login を済ませてください。", "gh (GitHub CLI) not found. Install it and run gh auth login.") };
  const fields = "number,title,author,headRefName,baseRefName,isDraft,labels,reviewDecision,mergeable,statusCheckRollup,updatedAt,url,latestReviews";
  me ??= await exec(gh, ["api", "user", "--jq", ".login"], { cwd, env: withGhOnPath(gh), signal }).then((out) => (out.code === 0 ? out.stdout.trim() || null : null), () => null);
  const result = await exec(gh, ["pr", "list", "--state", "open", "--limit", "50", "--json", fields], { cwd, env: withGhOnPath(gh), signal });
  if (result.code !== 0) return { prs: [], error: stripAnsi(result.stderr).trim().split("\n").slice(0, 4).join("\n") || tr("gh pr list が失敗しました。", "gh pr list failed.") };
  const rows = JSON.parse(result.stdout || "[]") as Array<Record<string, unknown>>;
  const prs = rows.map((row): PrItem => ({
    number: Number(row.number),
    title: String(row.title ?? ""),
    author: String((row.author as { login?: string } | undefined)?.login ?? ""),
    headRefName: String(row.headRefName ?? ""),
    baseRefName: String(row.baseRefName ?? ""),
    isDraft: row.isDraft === true,
    labels: ((row.labels as Array<{ name?: string }> | undefined) ?? []).map((label) => String(label.name ?? "")).filter((name) => name !== ""),
    reviewDecision: String(row.reviewDecision ?? ""),
    mergeable: String(row.mergeable ?? ""),
    checks: summarizeChecks(row.statusCheckRollup),
    updatedAt: String(row.updatedAt ?? ""),
    url: String(row.url ?? ""),
    mine: me !== null && (row.author as { login?: string } | undefined)?.login === me,
    coderabbit: coderabbitState(row.latestReviews),
    recommended: false,
  }));
  // Yours first, then those CodeRabbit left comments on, then the most recently updated.
  const rank = (pr: PrItem) => (pr.mine ? 0 : 2) + (pr.coderabbit === "changes" || pr.coderabbit === "commented" ? 0 : 1);
  for (const pr of prs) pr.recommended = pr.mine || pr.coderabbit === "changes" || pr.coderabbit === "commented";
  prs.sort((a, b) => rank(a) - rank(b) || b.updatedAt.localeCompare(a.updatedAt));
  return { prs, error: null };
}

// ---------------------------------------------------------------------------
// takt merge / takt caccia

function flowArgs(flow: PrFlow): { args: string[]; mode: string } {
  if (flow.flow === "caccia") return { args: ["caccia", "--", String(flow.pr)], mode: `caccia #${flow.pr}` };
  const args = ["merge"];
  if (flow.workflow) args.push("--workflow", flow.workflow);
  if (flow.pr !== undefined) {
    // A number bypasses every selection condition.
    args.push("--", String(flow.pr));
    return { args, mode: `merge #${flow.pr}` };
  }
  const hasFilter = flow.author || flow.labels.length > 0 || flow.base || flow.head || flow.managedByTakt;
  if (!flow.text && !hasFilter) throw new Error(tr("PR 番号、選択テキスト、絞り込み条件のどれかが必要です", "A PR number, selection text or a filter is required"));
  if (flow.author) args.push("--author", flow.author);
  for (const label of flow.labels) args.push("--label", label);
  if (flow.base) args.push("--base", flow.base);
  if (flow.head) args.push("--head", flow.head);
  if (flow.managedByTakt) args.push("--managed-by-takt");
  if (flow.includeForks) args.push("--include-forks");
  if (flow.includeDraft) args.push("--include-draft");
  if (flow.concurrency !== undefined) args.push("--concurrency", String(flow.concurrency));
  if (flow.text) args.push("--", flow.text);
  return { args, mode: flow.text ? tr("merge（AI 選択）", "merge (AI selection)") : tr("merge（条件）", "merge (filter)") };
}

export function managerHostHandlers(): HostHandlersFor<typeof managerHostMethods> {
  return {
    daemon_status: (_input, context) => daemonStatus(context),
    daemon_start: async (_input, context) => {
      const current = await daemonStatus(context);
      if (current.running) throw new Error(tr(`daemon はすでに動いています（pid ${current.pid}${current.resident ? "、常駐" : "、非常駐"}）。常駐にするには先に停止してください。`, `The daemon is already running (pid ${current.pid}${current.resident ? ", resident" : ", not resident"}). Stop it first to make it resident.`));
      // Foreground `takt daemon --resident`, kept alive as a detached job.
      startJob(context, {
        kind: DAEMON_KIND,
        key: "global",
        mode: "daemon",
        cwd: homedir(),
        script: 'takt "$@"',
        args: ["daemon", "--resident"],
        windows: () => ({ steps: [taktStep(["daemon", "--resident"])] }),
      });
      for (let attempt = 0; attempt < 20; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 250));
        const status = await daemonStatus(context);
        if (status.running) return status;
        if (!jobStatus(context, DAEMON_KIND, "global").running) break;
      }
      return daemonStatus(context);
    },
    daemon_stop: async ({ cwd }, context) => {
      const stop = taktCommand("takt", ["daemon", "stop"]);
      const result = await runCommand(stop.file, stop.args, { cwd, signal: context.signal, timeoutMs: 45_000 });
      return { status: await daemonStatus(context), output: result.output.trim() };
    },
    pr_list: ({ cwd }, context) => prList(cwd, context.signal),
    pr_job_status: ({ cwd }, context) => jobStatus(context, PR_KIND, cwd, 150),
    pr_job_start: async ({ cwd, flow }, context) => {
      const { args, mode } = flowArgs(flow);
      const gh = await findGh();
      const env: Record<string, string> = gh === null ? {} : { PATH: withGhOnPath(gh).PATH ?? "" };
      startJob(context, {
        kind: PR_KIND,
        key: cwd,
        mode,
        cwd,
        script: 'takt "$@"',
        args,
        env,
        windows: () => ({ steps: [taktStep(args)] }),
      });
      return jobStatus(context, PR_KIND, cwd, 150);
    },
    pr_job_stop: ({ cwd }, context) => {
      stopJob(context, PR_KIND, cwd);
      return jobStatus(context, PR_KIND, cwd, 150);
    },
  };
}
