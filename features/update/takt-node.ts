// Run a short script against the installed TAKT in a fresh Node process.
//
// Importing TAKT's dist/ into the host worker works, but ES modules are cached
// per URL: after an update the worker would keep the old code (and a mix of old
// and new when only one file is re-imported). A child process always sees what
// is on disk now, never reads the worker's stdin, and cannot break the worker
// if TAKT's internals moved.
import { spawn } from "node:child_process";
import { childEnv, findTaktRoot, stripAnsi } from "../../lib/host-lib.js";

export interface NodeRun {
  ok: boolean;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  /** Set when the process could not be started or timed out. */
  error: string | null;
}

function spawnNode(command: string, code: string, args: string[], stdin: string | undefined, timeoutMs: number): Promise<NodeRun> {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(command, ["--input-type=module", "-e", code, ...args], {
        env: childEnv({ TAKT_NO_TTY: "1", NO_UPDATE_NOTIFIER: "1" }),
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch (error) {
      resolve({ ok: false, exitCode: null, stdout: "", stderr: "", error: error instanceof Error ? error.message : String(error) });
      return;
    }
    let stdout = "";
    let stderr = "";
    let error: string | null = null;
    const timer = setTimeout(() => {
      error = `timed out after ${Math.round(timeoutMs / 1000)}s`;
      child.kill("SIGKILL");
    }, timeoutMs);
    child.stdout.on("data", (chunk: Buffer) => {
      stdout = (stdout + chunk.toString("utf8")).slice(-400_000);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString("utf8")).slice(-20_000);
    });
    child.stdin.on("error", () => undefined);
    child.on("error", (spawnError) => {
      clearTimeout(timer);
      resolve({ ok: false, exitCode: null, stdout, stderr, error: spawnError.message });
    });
    child.on("close", (exitCode) => {
      clearTimeout(timer);
      resolve({ ok: exitCode === 0 && error === null, exitCode, stdout, stderr: stripAnsi(stderr), error });
    });
    child.stdin.end(stdin ?? "");
  });
}

/**
 * Run `code` (an ES module body) with `node`. process.argv.slice(1) are `args`;
 * the TAKT package directory is always the first one. stdin carries `input`.
 */
export async function runTaktNode(code: string, args: string[] = [], input?: string, timeoutMs = 30_000): Promise<NodeRun> {
  const root = findTaktRoot();
  if (!root) return { ok: false, exitCode: null, stdout: "", stderr: "", error: "takt is not on PATH" };
  const first = await spawnNode("node", code, [root, ...args], input, timeoutMs);
  if (first.exitCode === null && first.error !== null && /ENOENT/.test(first.error)) {
    return spawnNode(process.execPath, code, [root, ...args], input, timeoutMs);
  }
  return first;
}

/** Last JSON object a script printed on stdout, or null. */
export function parseJsonOutput<T>(run: NodeRun): T | null {
  const text = run.stdout.trim();
  if (text === "") return null;
  try {
    return JSON.parse(text) as T;
  } catch {
    const last = text.split("\n").filter((line) => line.startsWith("{") || line.startsWith("[")).at(-1);
    if (!last) return null;
    try {
      return JSON.parse(last) as T;
    } catch {
      return null;
    }
  }
}

// ---------------------------------------------------------------------------
// Scripts. Each prints one JSON document on stdout.

/** stdin: JSON { kind: "runtime" | "global" | "project", value } → { ok, error } using TAKT's own schema. */
export const VALIDATE_SCRIPT = `
import { join } from "node:path";
import { pathToFileURL } from "node:url";
const [root, kind] = process.argv.slice(1);
let input = "";
process.stdin.setEncoding("utf8");
for await (const chunk of process.stdin) input += chunk;
const out = (value) => process.stdout.write(JSON.stringify(value));
try {
  const { value } = JSON.parse(input);
  const url = (path) => pathToFileURL(join(root, "dist", path)).href;
  let schema;
  if (kind === "runtime") schema = (await import(url("infra/config/runtime-provider/schema.js"))).RuntimeProviderFileSchema;
  else schema = (await import(url("core/models/config-schemas.js")))[kind === "global" ? "GlobalConfigSchema" : "ProjectConfigSchema"];
  if (!schema) { out({ ok: true, loaded: false, error: "schema not exported" }); }
  else {
    const result = schema.safeParse(value);
    if (result.success) out({ ok: true, loaded: true, error: null });
    else out({ ok: false, loaded: true, error: result.error.issues.slice(0, 8).map((issue) => (issue.path.map(String).join(".") || "(root)") + ": " + issue.message).join("\\n") });
  }
} catch (error) {
  out({ ok: true, loaded: false, error: String(error && error.message || error) });
}
`;

/**
 * args: files as "kind:path" (kind runtime | global | project). Checks that the
 * schemas load and that each existing file validates; prints
 * { schemas: { runtime, global, project }, files: [{ kind, path, exists, ok, error }] }.
 */
export const CHECK_SCRIPT = `
import { createRequire } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
const [root, ...files] = process.argv.slice(1);
const url = (path) => pathToFileURL(join(root, "dist", path)).href;
const result = { schemas: {}, files: [] };
const schemas = {};
try { schemas.runtime = (await import(url("infra/config/runtime-provider/schema.js"))).RuntimeProviderFileSchema; result.schemas.runtime = Boolean(schemas.runtime); } catch (error) { result.schemas.runtime = String(error && error.message || error); }
try {
  const models = await import(url("core/models/config-schemas.js"));
  schemas.global = models.GlobalConfigSchema; schemas.project = models.ProjectConfigSchema;
  result.schemas.global = Boolean(schemas.global); result.schemas.project = Boolean(schemas.project);
} catch (error) { result.schemas.global = result.schemas.project = String(error && error.message || error); }
let yaml = null;
try { yaml = createRequire(join(root, "package.json"))("yaml"); } catch (error) { result.yamlError = String(error && error.message || error); }
for (const entry of files) {
  const index = entry.indexOf(":");
  const kind = entry.slice(0, index), path = entry.slice(index + 1);
  const row = { kind, path, exists: existsSync(path), ok: true, error: null };
  if (row.exists && yaml && schemas[kind]) {
    try {
      const value = yaml.parse(readFileSync(path, "utf8"));
      if (value !== null && value !== undefined) {
        const parsed = schemas[kind].safeParse(value);
        if (!parsed.success) { row.ok = false; row.error = parsed.error.issues.slice(0, 5).map((issue) => (issue.path.map(String).join(".") || "(root)") + ": " + issue.message).join("\\n"); }
      }
    } catch (error) { row.ok = false; row.error = String(error && error.message || error); }
  }
  result.files.push(row);
}
process.stdout.write(JSON.stringify(result));
`;

/** Managed SDK states from TAKT's own inspection, plus installed and pinned package versions. */
export const SDK_SCRIPT = `
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
const [root] = process.argv.slice(1);
const url = (path) => pathToFileURL(join(root, "dist", path)).href;
const out = (value) => process.stdout.write(JSON.stringify(value));
const readDeps = (dir) => {
  try { return JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).dependencies ?? {}; } catch { return null; }
};
try {
  const definitions = await import(url("infra/managed-providers/definitions.js"));
  const loader = await import(url("infra/managed-providers/loader.js"));
  const configDir = process.env.TAKT_CONFIG_DIR || join(homedir(), ".takt");
  const providers = [];
  for (const provider of definitions.MANAGED_PROVIDERS) {
    let state = { state: "missing" };
    try { state = await loader.inspectProviderInstallation(provider); } catch (error) { state = { state: "missing", cause: error }; }
    const pinned = readDeps(join(root, "managed", provider)) ?? {};
    const installedDir = state.directory ?? (existsSync(join(configDir, provider, "sdk")) ? join(configDir, provider, "sdk") : null);
    const installed = installedDir ? readDeps(installedDir) : null;
    const all = Object.keys(pinned);
    const names = all.length > 4 ? (all.filter((name) => name === "@deepseek-ai/dsh" || name === "@deepseek-ai/dsh-sdk-client").length > 0 ? all.filter((name) => name === "@deepseek-ai/dsh" || name === "@deepseek-ai/dsh-sdk-client") : all.slice(0, 4)) : all;
    providers.push({
      provider,
      state: state.state,
      cause: state.cause ? String(state.cause.message || state.cause).split("\\n")[0].slice(0, 300) : null,
      sizeMb: definitions.MANAGED_PROVIDER_SIZE_MB?.[provider] ?? null,
      packages: names.map((name) => ({ name, installed: installed ? installed[name] ?? null : null, pinned: pinned[name] ?? null })),
    });
  }
  out({ providers, error: null });
} catch (error) {
  out({ providers: [], error: String(error && error.message || error) });
}
`;
