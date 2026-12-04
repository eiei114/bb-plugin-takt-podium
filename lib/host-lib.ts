// Shared host-side helpers. Runs on the machine that owns a project checkout.
//
// - callTakt: one long-lived `takt-mcp --tool-set all` per project root.
// - taktCommand: how to start `takt` / `takt-mcp` without a shell (Windows
//   runs their JavaScript entries, because the .cmd shims need one).
// - jobs: commands started detached so they outlive this worker (takt run,
//   takt merge, npm install…); record and log live in the plugin data dir.
// - runCommand / runCommandToFile: one-shot commands with captured output.
// - importTakt: load a module from the installed TAKT's dist/ (internals).
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { experimental_sanitizeInheritedChildProcessEnv, type ExperimentalHostRpcContext } from "@get-bb/plugin-sdk/host";
import type { hostSignals } from "../contract.js";
import packageJson from "../package.json";
import { findTaktPackage } from "./find-executable.mjs";
import { npmEntry, startLauncher, stopTree, taktBinEntry, taktEntry } from "./job-windows.mjs";

export type HostContext = ExperimentalHostRpcContext<typeof hostSignals>;

export const TAIL_LINES = 40;

export function childEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  return { ...experimental_sanitizeInheritedChildProcessEnv({ env: process.env }), ...extra };
}

export function hashKey(value: string, length = 16): string {
  return createHash("sha256").update(value).digest("hex").slice(0, length);
}

// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007]*\u0007/g;

export function stripAnsi(text: string): string {
  return text.replace(ANSI, "");
}

export function tailFile(file: string, lines = TAIL_LINES): string[] {
  if (!existsSync(file)) return [];
  const plain = stripAnsi(readFileSync(file, "utf8")).replace(/\r/g, "\n");
  return plain.split("\n").map((line) => line.trimEnd()).filter((line) => line !== "").slice(-lines);
}

export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// takt-mcp client pool

const MCP_IDLE_MS = 5 * 60_000;
const MCP_CALL_TIMEOUT_MS = 120_000;

interface McpServer {
  child: ChildProcessWithoutNullStreams;
  ready: Promise<void>;
  pending: Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>;
  nextId: number;
  idleTimer: NodeJS.Timeout | undefined;
  stderr: string;
}

const mcpServers = new Map<string, McpServer>();

function closeMcp(cwd: string): void {
  const server = mcpServers.get(cwd);
  if (!server) return;
  mcpServers.delete(cwd);
  if (server.idleTimer) clearTimeout(server.idleTimer);
  server.child.kill();
  for (const { reject } of server.pending.values()) reject(new Error("takt-mcp closed"));
}

export function closeAllMcp(): void {
  for (const cwd of [...mcpServers.keys()]) closeMcp(cwd);
}

function scheduleIdleClose(cwd: string, server: McpServer): void {
  if (server.idleTimer) clearTimeout(server.idleTimer);
  server.idleTimer = setTimeout(() => closeMcp(cwd), MCP_IDLE_MS);
  server.idleTimer.unref();
}

function mcpRequest(server: McpServer, method: string, params: unknown, signal?: AbortSignal): Promise<unknown> {
  const id = server.nextId++;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      server.pending.delete(id);
      reject(new Error(`takt-mcp ${method} timed out`));
    }, MCP_CALL_TIMEOUT_MS);
    const finish = (fn: () => void) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      fn();
    };
    const onAbort = () => {
      server.pending.delete(id);
      finish(() => reject(new Error("cancelled")));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    server.pending.set(id, {
      resolve: (value) => finish(() => resolve(value)),
      reject: (error) => finish(() => reject(error)),
    });
    server.child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
  });
}

function startMcp(cwd: string): McpServer {
  const command = taktCommand("takt-mcp", ["--tool-set", "all"]);
  const child = spawn(command.file, command.args, { cwd, env: childEnv(), stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  const server: McpServer = { child, ready: Promise.resolve(), pending: new Map(), nextId: 1, idleTimer: undefined, stderr: "" };
  let buffer = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    buffer += chunk;
    let newline: number;
    while ((newline = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (line === "") continue;
      let message: { id?: number; result?: unknown; error?: { message?: string } };
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      if (typeof message.id !== "number") continue;
      const waiter = server.pending.get(message.id);
      if (!waiter) continue;
      server.pending.delete(message.id);
      if (message.error) waiter.reject(new Error(message.error.message ?? "takt-mcp error"));
      else waiter.resolve(message.result);
    }
  });
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => {
    server.stderr = (server.stderr + chunk).slice(-4000);
  });
  child.on("error", (error) => {
    for (const { reject } of server.pending.values()) reject(new Error(`takt-mcp: ${error.message}`));
    mcpServers.delete(cwd);
  });
  child.on("exit", () => {
    for (const { reject } of server.pending.values()) {
      reject(new Error(`takt-mcp exited${server.stderr ? `: ${server.stderr.trim().split("\n").at(-1)}` : ""}`));
    }
    server.pending.clear();
    if (mcpServers.get(cwd) === server) mcpServers.delete(cwd);
  });
  server.ready = mcpRequest(server, "initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "bb-plugin-takt", version: packageJson.version },
  }).then(() => {
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
  });
  mcpServers.set(cwd, server);
  return server;
}

/**
 * Wait for a takt-mcp to finish starting, or for `signal`. Starting takes a
 * while (around ten seconds on a cold Windows host), and a caller with a time
 * budget must get its answer before the host call's own deadline. The server
 * keeps starting in the pool, so the next call finds it ready.
 */
function untilReady(server: McpServer, signal?: AbortSignal): Promise<void> {
  if (!signal) return server.ready;
  if (signal.aborted) return Promise.reject(new Error("cancelled"));
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(new Error("cancelled"));
    signal.addEventListener("abort", onAbort, { once: true });
    server.ready.then(
      () => {
        signal.removeEventListener("abort", onAbort);
        resolve();
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}

/** Call a takt-mcp tool for a project root. The caller checks the tool against its allow list. */
export async function callTakt(cwd: string, tool: string, args: Record<string, unknown>, signal?: AbortSignal) {
  const server = mcpServers.get(cwd) ?? startMcp(cwd);
  scheduleIdleClose(cwd, server);
  await untilReady(server, signal);
  const result = (await mcpRequest(server, "tools/call", { name: tool, arguments: { ...args, cwd } }, signal)) as {
    isError?: boolean;
    content?: Array<{ type: string; text?: string }>;
  };
  const text = (result.content ?? []).filter((block) => block.type === "text").map((block) => block.text ?? "").join("\n");
  return { ok: result.isError !== true, text };
}

/** callTakt, parsed as JSON; throws with TAKT's message when the tool fails. */
export async function callTaktJson<T = Record<string, unknown>>(cwd: string, tool: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
  const { ok, text } = await callTakt(cwd, tool, args, signal);
  if (!ok) throw new Error(text || `${tool} failed`);
  return JSON.parse(text) as T;
}

// ---------------------------------------------------------------------------
// One-shot commands

export interface CommandResult {
  exitCode: number;
  output: string;
}

/** Run a command with stdout and stderr captured together (ANSI stripped, last 200 kB). */
export function runCommand(
  command: string,
  args: string[],
  options: { cwd?: string; signal?: AbortSignal; env?: Record<string, string>; timeoutMs?: number } = {},
): Promise<CommandResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: childEnv({ TAKT_NO_TTY: "1", ...(options.env ?? {}) }),
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      ...(options.signal ? { signal: options.signal } : {}),
    });
    let output = "";
    const append = (chunk: Buffer) => {
      output = (output + chunk.toString("utf8")).slice(-200_000);
    };
    child.stdout.on("data", append);
    child.stderr.on("data", append);
    const timer = options.timeoutMs ? setTimeout(() => child.kill("SIGTERM"), options.timeoutMs) : undefined;
    child.on("error", (error) => {
      if (timer) clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      if (timer) clearTimeout(timer);
      resolve({ exitCode: code ?? 1, output: stripAnsi(output) });
    });
  });
}

/**
 * Run a command whose stdout must be read whole. takt exits before a piped
 * stdout drains, so stdout goes to a file in the worker's temp dir.
 */
export function runCommandToFile(
  context: HostContext,
  command: string,
  args: string[],
  options: { cwd?: string; signal?: AbortSignal; env?: Record<string, string> } = {},
): Promise<{ exitCode: number; stdout: string }> {
  const file = join(context.experimental_paths.tempDir, `out-${hashKey(`${command} ${args.join(" ")} ${options.cwd ?? ""}`, 12)}-${Date.now()}.txt`);
  const fd = openSync(file, "w");
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: childEnv({ TAKT_NO_TTY: "1", ...(options.env ?? {}) }),
      stdio: ["ignore", fd, "ignore"],
      windowsHide: true,
      ...(options.signal ? { signal: options.signal } : {}),
    });
    closeSync(fd);
    child.on("error", reject);
    child.on("close", (code) => {
      try {
        resolve({ exitCode: code ?? 1, stdout: readFileSync(file, "utf8") });
      } catch (error) {
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  });
}

// ---------------------------------------------------------------------------
// Detached jobs

export interface JobStatus {
  running: boolean;
  /** Caller-defined label, such as "run" or "watch". */
  mode: string | null;
  pid: number | null;
  startedAt: string | null;
  exitCode: number | null;
  /** Last lines of the job's output, newest last. */
  tail: string[];
}

interface JobRecord {
  mode: string;
  pid: number;
  startedAt: string;
  logFile: string;
}

const EXIT_MARKER = "[bb-plugin-takt] exit ";

/** One command a Windows job runs, without a shell. */
export interface WindowsJobStep {
  /** Line printed before the step, like the shell's `echo "== npm install"`. */
  echo?: string;
  file: string;
  args: string[];
}

/** The Windows form of a job: the steps a POSIX shell script would run, in order. */
export interface WindowsJob {
  steps: WindowsJobStep[];
}

/** A Windows step that runs `args` with the TAKT in package directory `root`. */
export function taktStepAt(root: string, args: string[], echo?: string): WindowsJobStep {
  return { ...(echo === undefined ? {} : { echo }), file: process.execPath, args: [taktEntry(root), ...args] };
}

/** A Windows step that runs the installed TAKT CLI, without its .cmd shim. */
export function taktStep(args: string[], echo?: string): WindowsJobStep {
  const root = findTaktRoot();
  if (!root) throw new Error("takt not found (check your PATH)");
  return taktStepAt(root, args, echo);
}

/** A Windows step that runs a Node module body, like `node --input-type=module -e "<source>"`. */
export function nodeStep(source: string, echo?: string): WindowsJobStep {
  return { ...(echo === undefined ? {} : { echo }), file: process.execPath, args: ["--input-type=module", "-e", source] };
}

/** A Windows step that runs npm from the given global prefix, without its shell shim. */
export function npmStep(prefix: string, args: string[], echo?: string): WindowsJobStep {
  return { ...(echo === undefined ? {} : { echo }), file: process.execPath, args: [npmEntry(prefix), ...args] };
}

function jobDir(context: HostContext, kind: string, key: string): string {
  const dir = join(context.experimental_paths.dataDir, kind, hashKey(key));
  mkdirSync(dir, { recursive: true });
  return dir;
}

function readJob(dir: string): JobRecord | null {
  const file = join(dir, "job.json");
  // Records written before jobs were generalized used runner.json.
  const legacy = join(dir, "runner.json");
  const path = existsSync(file) ? file : existsSync(legacy) ? legacy : null;
  if (!path) return null;
  try {
    return JSON.parse(readFileSync(path, "utf8")) as JobRecord;
  } catch {
    return null;
  }
}

/** The job's log file and start time, or null when it never ran. */
export function jobLog(context: HostContext, kind: string, key: string): { logFile: string; startedAt: string } | null {
  const record = readJob(jobDir(context, kind, key));
  return record ? { logFile: record.logFile, startedAt: record.startedAt } : null;
}

export function jobStatus(context: HostContext, kind: string, key: string, lines = TAIL_LINES): JobStatus {
  const record = readJob(jobDir(context, kind, key));
  if (!record) return { running: false, mode: null, pid: null, startedAt: null, exitCode: null, tail: [] };
  const running = isAlive(record.pid);
  const tail = tailFile(record.logFile, lines);
  let exitCode: number | null = null;
  if (!running) {
    const marker = [...tailFile(record.logFile, 5)].reverse().find((line) => line.startsWith(EXIT_MARKER));
    const code = marker ? Number(marker.slice(EXIT_MARKER.length)) : NaN;
    exitCode = Number.isFinite(code) ? code : null;
  }
  return { running, mode: record.mode, pid: record.pid, startedAt: record.startedAt, exitCode, tail };
}

/**
 * Start `script` with /bin/sh, detached, logging to the job's log. `args`
 * become $1… so values never need shell quoting. The exit code is appended
 * to the log so a finished job can be told from a crashed one.
 *
 * Windows has neither /bin/sh nor a way to spawn a `takt.cmd` shim without a
 * shell, so there the job runs `windows()` instead: the same steps as direct
 * commands under a Node launcher (lib/job-windows.mjs), which writes the same
 * log and exit marker. `windows` is a function so the POSIX path still starts
 * exactly what it started before.
 */
export function startJob(
  context: HostContext,
  options: {
    kind: string;
    key: string;
    mode: string;
    cwd: string;
    /** POSIX form: a shell script, with `args` as $1… */
    script: string;
    args?: string[];
    env?: Record<string, string>;
    /** Windows form: the same steps, built only when a job really starts there. */
    windows?: () => WindowsJob;
  },
): JobStatus {
  const dir = jobDir(context, options.kind, options.key);
  const current = readJob(dir);
  if (current && isAlive(current.pid)) {
    throw new Error(`${current.mode} is already running (pid ${current.pid})`);
  }
  const logFile = join(dir, "job.log");
  writeFileSync(logFile, `[bb-plugin-takt] ${options.mode} in ${options.cwd} at ${new Date().toISOString()}\n`);
  const pid = process.platform === "win32" ? startWindowsJob(dir, logFile, options) : startShellJob(logFile, options);
  if (pid === undefined) throw new Error(`Failed to start ${options.mode}`);
  writeFileSync(join(dir, "job.json"), JSON.stringify({ mode: options.mode, pid, startedAt: new Date().toISOString(), logFile }));
  return jobStatus(context, options.kind, options.key);
}

interface JobStartOptions {
  mode: string;
  cwd: string;
  script: string;
  args?: string[];
  env?: Record<string, string>;
  windows?: () => WindowsJob;
}

function jobEnv(options: JobStartOptions): NodeJS.ProcessEnv {
  return childEnv({ TAKT_NO_TTY: "1", ...(options.env ?? {}) });
}

function startShellJob(logFile: string, options: JobStartOptions): number | undefined {
  const fd = openSync(logFile, "a");
  const child = spawn("/bin/sh", ["-c", `{ ${options.script}\n} < /dev/null; echo "${EXIT_MARKER}$?"`, "job", ...(options.args ?? [])], {
    cwd: options.cwd,
    env: jobEnv(options),
    detached: true,
    stdio: ["ignore", fd, fd],
  });
  closeSync(fd);
  if (child.pid === undefined) return undefined;
  child.unref();
  return child.pid;
}

/** Write the launcher and its steps, then start the launcher detached, logging to the job log. */
function startWindowsJob(dir: string, logFile: string, options: JobStartOptions): number | undefined {
  const job = options.windows?.();
  if (!job) throw new Error(`${options.mode} cannot run on Windows yet`);
  return startLauncher(dir, logFile, { cwd: options.cwd, marker: EXIT_MARKER, steps: job.steps }, { env: jobEnv(options) });
}

/** Interrupt a job's whole process group (the shell leads it). */
export function stopJob(context: HostContext, kind: string, key: string, signal: NodeJS.Signals = "SIGINT"): JobStatus {
  const record = readJob(jobDir(context, kind, key));
  if (record && isAlive(record.pid)) {
    if (process.platform === "win32") {
      // Windows has no process groups or signals: kill the tree, forcefully if it lingers.
      stopTree(record.pid, { alive: isAlive });
    } else {
      try {
        process.kill(-record.pid, signal);
      } catch {
        process.kill(record.pid, signal);
      }
    }
  }
  return jobStatus(context, kind, key);
}

// ---------------------------------------------------------------------------
// The installed TAKT

/**
 * The installed TAKT package directory (the one `takt` on PATH runs), or null.
 * TAKT_ROOT wins; see lib/find-executable.mjs for the search.
 */
export function findTaktRoot(): string | null {
  return findTaktPackage("dist", { command: "takt" });
}

/**
 * How to start one of TAKT's commands (`takt`, `takt-mcp`) without a shell.
 *
 * macOS and Linux: the command name, found on PATH as before. Windows: npm
 * installs these as .cmd shims, which Node cannot spawn without a shell (a bare
 * `takt-mcp` fails with ENOENT), so the command's JavaScript entry from the
 * TAKT package runs with this Node, the same way Windows jobs run takt. With
 * no TAKT package found, the bare name is kept (a mise .exe shim still runs).
 */
export function taktCommand(name: "takt" | "takt-mcp", args: string[]): { file: string; args: string[] } {
  if (process.platform !== "win32") return { file: name, args };
  const root = findTaktRoot();
  const entry = root ? taktBinEntry(root, name) : null;
  return entry ? { file: process.execPath, args: [entry, ...args] } : { file: name, args };
}

export function installedTaktVersion(root = findTaktRoot()): string | null {
  if (!root) return null;
  try {
    return (JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { version?: string }).version ?? null;
  } catch {
    return null;
  }
}

const taktModules = new Map<string, Promise<unknown>>();

/**
 * Import a module from the installed TAKT's dist/, such as
 * "infra/config/runtime-provider/schema.js". These are TAKT internals: a TAKT
 * update may move them, so callers must handle a rejected import.
 */
export function importTakt<T = Record<string, unknown>>(relativePath: string): Promise<T> {
  const root = findTaktRoot();
  if (!root) return Promise.reject(new Error("takt is not on PATH"));
  // ES modules are cached by URL for the worker's lifetime; the version in the
  // query makes an updated TAKT load fresh instead of reusing the old code.
  const url = `${pathToFileURL(join(root, "dist", relativePath)).href}?takt=${installedTaktVersion(root) ?? "unknown"}`;
  if (!taktModules.has(url)) taktModules.set(url, import(/* @vite-ignore */ url));
  return taktModules.get(url) as Promise<T>;
}
