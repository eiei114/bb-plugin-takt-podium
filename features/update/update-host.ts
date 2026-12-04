// Host side of the TAKT update feature: what is installed, what is new, and the
// update / rollback job. Nothing here installs anything until update_start.
import { accessSync, constants, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join } from "node:path";
import { parse as parseYaml } from "yaml";
import { tr } from "../../lib/lang.js";
import { findExecutable, findExecutables, isMiseShim } from "../../lib/find-executable.mjs";
import { npmEntry, taktEntry } from "../../lib/job-windows.mjs";
import {
  callTaktJson,
  childEnv,
  closeAllMcp,
  findTaktRoot,
  installedTaktVersion,
  isAlive,
  jobStatus,
  npmStep,
  runCommand,
  startJob,
  taktCommand,
  taktStep,
  taktStepAt,
  type HostContext,
} from "../../lib/host-lib.js";
import { affectsOf, compareVersions, parseChangelog, parseVersion, type UserSetup } from "./changelog.js";
import type { Changelog, SdkRow, TaktInstall, UpdateCheck, UpdateCheckResult, UpdateState, UpdateStatus } from "./contract.js";
import { CHECK_SCRIPT, parseJsonOutput, runTaktNode, SDK_SCRIPT } from "./takt-node.js";

const UPDATE_KIND = "takt-update";
const UPDATE_KEY = "global";
const SDK_KIND = "takt-sdk";
const CHECK_TTL_MS = 6 * 3600_000;
const COMMANDS = ["takt", "takt-mcp", "takt-acp"] as const;
/**
 * Windows lays installs out differently: PATH is ";"-separated, npm's global
 * prefix is itself on PATH (takt.cmd next to node_modules\takt), its commands
 * are .cmd shims, and a mise shim is a launcher rather than a link to mise.
 */
const WINDOWS = process.platform === "win32";

// ---------------------------------------------------------------------------
// Small helpers

function updateDir(context: HostContext): string {
  const dir = join(context.experimental_paths.dataDir, "update");
  mkdirSync(dir, { recursive: true });
  return dir;
}

function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as T;
  } catch {
    return null;
  }
}

function writeJson(file: string, value: unknown): void {
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

function readYamlFile(file: string): Record<string, unknown> | null {
  try {
    const value = parseYaml(readFileSync(file, "utf8")) as unknown;
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function fetchText(url: string, accept?: string): Promise<string> {
  if (typeof fetch === "function") {
    const response = await fetch(url, { headers: accept ? { accept } : {}, signal: AbortSignal.timeout(10_000) });
    if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
    return response.text();
  }
  const result = await runCommand("curl", ["-fsSL", "--max-time", "10", ...(accept ? ["-H", `accept: ${accept}`] : []), url], { timeoutMs: 15_000 });
  if (result.exitCode !== 0) throw new Error(`${url}: curl exit ${result.exitCode}`);
  return result.output;
}

// ---------------------------------------------------------------------------
// Installs on PATH

function pathDirs(): string[] {
  return (childEnv().PATH ?? "").split(delimiter).filter((dir) => dir !== "");
}

/** Where `command` is in each PATH directory: the bare name on macOS / Linux, the first PATHEXT match (takt.cmd…) on Windows. */
function commandHits(command: string): string[] {
  return WINDOWS ? findExecutables(command, childEnv()) : pathDirs().map((dir) => join(dir, command));
}

function packageRootOf(file: string): string | null {
  let dir = dirname(file);
  // npm's global layout on Windows: the .cmd shim sits next to node_modules\takt, not inside it.
  if (WINDOWS) {
    const beside = join(dir, "node_modules", "takt");
    if (readJson<{ name?: string }>(join(beside, "package.json"))?.name === "takt") return beside;
  }
  for (let depth = 0; depth < 8 && dir !== dirname(dir); depth += 1) {
    const manifest = join(dir, "package.json");
    if (existsSync(manifest)) {
      const pkg = readJson<{ name?: string }>(manifest);
      if (pkg?.name === "takt") return dir;
    }
    dir = dirname(dir);
  }
  return null;
}

function versionOf(root: string): string | null {
  return readJson<{ version?: string }>(join(root, "package.json"))?.version ?? null;
}

function viaOf(root: string | null, realPath: string | null): TaktInstall["via"] {
  const text = root ?? realPath ?? "";
  if (/[\\/]mise[\\/]/.test(text)) return "mise";
  if (root && /node_modules[\\/]takt$/.test(root)) return "npm";
  return "other";
}

async function scanInstalls(cwd: string): Promise<TaktInstall[]> {
  const installs: TaktInstall[] = [];
  const seenFirst = new Set<string>();
  const seenRoots = new Set<string>();
  for (const command of [...COMMANDS, "takt-acp-bb"]) {
    for (const path of commandHits(command)) {
      let realPath: string | null = null;
      try {
        if (!statSync(path).isFile()) continue;
        realPath = realpathSync(path);
      } catch {
        continue;
      }
      const active = !seenFirst.has(command);
      seenFirst.add(command);
      if (command === "takt-acp-bb") {
        installs.push({ command, path, realPath, root: null, version: null, active, via: "plugin", note: tr("bb 用の ACP ラッパー（このプラグイン同梱）", "ACP wrapper for bb (bundled with this plugin)") });
        continue;
      }
      let root: string | null = null;
      let note: string | null = null;
      let shim = false;
      if (isMiseShim(path) || basename(realPath) === "mise") {
        shim = true;
        // `mise which` only reports; it does not install anything. A POSIX shim is a link to mise
        // itself; a Windows shim is a launcher that would run the tool, so mise comes from PATH there.
        const mise = WINDOWS ? findExecutable("mise", childEnv()) : realPath;
        const which = mise ? await runCommand(mise, ["which", command], { cwd, timeoutMs: 8_000 }).catch(() => null) : null;
        const found = which?.output.split("\n").map((line) => line.trim()).filter((line) => isAbsolute(line)).at(-1);
        if (which && which.exitCode === 0 && found) {
          try {
            // npm's .bin entries are wrapper scripts; the package sits next to .bin.
            const modules = /^(.*[\\/]node_modules)[\\/]\.bin[\\/]/.exec(found)?.[1];
            root = modules ? packageRootOf(join(realpathSync(join(modules, "takt")), "x")) : packageRootOf(realpathSync(found));
          } catch {
            root = null;
          }
          note = tr("mise の shim。このプロジェクトでは mise.toml のバージョンが使われる", "mise shim. This project uses the version from mise.toml");
        } else {
          note = tr("mise の shim（このプロジェクトには takt がインストールされていない）", "mise shim (takt is not installed for this project)");
        }
      } else {
        root = packageRootOf(realPath);
      }
      if (root) seenRoots.add(root);
      installs.push({ command, path, realPath, root, version: root ? versionOf(root) : null, active, via: shim ? "mise" : viaOf(root, realPath), note });
    }
  }
  // npm global folders next to PATH entries that no command points at (left-over copies).
  // POSIX: <prefix>/bin is on PATH and the package is in <prefix>/lib/node_modules; Windows: <prefix> itself is on PATH.
  for (const dir of pathDirs()) {
    const root = WINDOWS ? join(dir, "node_modules", "takt") : join(dirname(dir), "lib", "node_modules", "takt");
    let real: string;
    try {
      real = realpathSync(root);
    } catch {
      continue;
    }
    if (seenRoots.has(real) || seenRoots.has(root) || !existsSync(join(real, "package.json"))) continue;
    seenRoots.add(real);
    installs.push({
      command: "takt",
      path: root,
      realPath: real,
      root: real,
      version: versionOf(real),
      active: false,
      via: "npm",
      note: tr("PATH のコマンドからは使われていない（npm のインストール先に残っているだけ）", "Not used by the command on PATH (only left in the npm install location)"),
    });
  }
  return installs;
}

function mismatchWarnings(installs: TaktInstall[]): string[] {
  const warnings: string[] = [];
  const active = installs.filter((install) => install.active && install.command !== "takt-acp-bb");
  const takt = active.find((install) => install.command === "takt");
  for (const install of active) {
    if (!takt || install === takt) continue;
    if (install.version && takt.version && install.version !== takt.version) {
      warnings.push(tr(`${install.command} は ${install.version}、takt は ${takt.version} です。takt を更新しても ${install.command} は変わりません（${install.path}）。`, `${install.command} is ${install.version} and takt is ${takt.version}. Updating takt does not change ${install.command} (${install.path}).`));
    } else if (install.root && takt.root && install.root !== takt.root) {
      warnings.push(tr(`${install.command} は takt と別の場所にあります（${install.root}）。`, `${install.command} is in a different location from takt (${install.root}).`));
    }
  }
  for (const install of installs) {
    if (install.active || install.command === "takt-acp-bb") continue;
    if (takt?.version && install.version && install.version !== takt.version) {
      warnings.push(
        install.via === "mise"
          ? tr(`mise.toml が TAKT を ${install.version} に固定しています（mise x -- takt で実行したときに使われます）。PATH の takt は ${takt.version} です。`, `mise.toml pins TAKT to ${install.version} (used when you run mise x -- takt). The takt on PATH is ${takt.version}.`)
          : tr(`別の場所にも TAKT ${install.version} があります（${install.root ?? install.path}）。使われるのは ${takt.version} です。`, `TAKT ${install.version} also exists elsewhere (${install.root ?? install.path}). ${takt.version} is the one in use.`),
      );
    }
  }
  for (const install of installs) {
    if (install.via === "mise" && install.active && install.command === "takt" && install.version && takt === install) {
      warnings.push(tr(`mise が takt を ${install.version} に固定しています。npm で更新しても、この shim が優先される間は変わりません。`, `mise pins takt to ${install.version}. Updating with npm changes nothing while this shim takes priority.`));
    }
  }
  return [...new Set(warnings)];
}

// ---------------------------------------------------------------------------
// npm

interface NpmInfo {
  prefix: string | null;
  path: string | null;
  version: string | null;
  error: string | null;
}

/** The npm global prefix that owns the TAKT package at `root`, or null (a mise install, a development link…). */
function npmPrefixOf(root: string): string | null {
  if (!WINDOWS) return /^(.*)\/lib\/node_modules\/takt$/.exec(root)?.[1] ?? null;
  // Windows: <prefix>\node_modules\takt, with npm's takt.cmd shim in <prefix> itself.
  const prefix = /^(.*)[\\/]node_modules[\\/]takt$/i.exec(root)?.[1] ?? null;
  return prefix !== null && existsSync(join(prefix, "takt.cmd")) ? prefix : null;
}

/** npm for a prefix: its bin/npm (or the one on PATH) on macOS / Linux; on Windows npm's JavaScript entry, run with this Node. */
function npmPath(prefix: string): string | null {
  if (WINDOWS) {
    const entry = npmEntry(prefix);
    return existsSync(entry) ? entry : null;
  }
  const owner = join(prefix, "bin", "npm");
  if (existsSync(owner)) return owner;
  for (const dir of pathDirs()) {
    if (existsSync(join(dir, "npm"))) return join(dir, "npm");
  }
  return null;
}

async function npmInfo(root: string | null): Promise<NpmInfo> {
  const prefix = root ? npmPrefixOf(root) : null;
  if (!prefix) return { prefix: null, path: null, version: null, error: null };
  const path = npmPath(prefix);
  if (!path) return { prefix, path: null, version: null, error: tr("npm が見つかりません", "npm not found") };
  // npm's own shims are scripts on Windows, so its entry runs with this Node there (as in the update job).
  const run = WINDOWS ? runCommand(process.execPath, [path, "--version"], { timeoutMs: 15_000 }) : runCommand(path, ["--version"], { timeoutMs: 15_000 });
  const result = await run.catch((error: unknown) => ({ exitCode: 1, output: errorMessage(error) }));
  if (result.exitCode !== 0) return { prefix, path, version: null, error: tr(`npm を実行できません: ${result.output.trim().split("\n").at(-1) ?? ""}`, `Cannot run npm: ${result.output.trim().split("\n").at(-1) ?? ""}`) };
  return { prefix, path, version: result.output.trim().split("\n").at(-1) ?? null, error: null };
}

function prefixWritable(prefix: string): boolean {
  try {
    accessSync(WINDOWS ? join(prefix, "node_modules") : join(prefix, "lib", "node_modules"), constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// The user's setup (for "does this breaking change touch me")

function taktHome(): string {
  return process.env.TAKT_CONFIG_DIR && process.env.TAKT_CONFIG_DIR !== "" ? process.env.TAKT_CONFIG_DIR : join(homedir(), ".takt");
}

function languageOf(cwd: string): "ja" | "en" {
  for (const file of [join(cwd, ".takt", "config.yaml"), join(taktHome(), "config.yaml")]) {
    const language = readYamlFile(file)?.language;
    if (language === "ja" || language === "en") return language;
  }
  return "en";
}

function userSetup(cwd: string): UserSetup {
  const providers = new Map<string, string[]>();
  const keys = new Set<string>();
  for (const file of [join(taktHome(), "runtime.yaml"), join(cwd, ".takt", "runtime.yaml")]) {
    const runtime = readYamlFile(file);
    if (!runtime) continue;
    for (const key of Object.keys(runtime)) keys.add(key);
    const section = runtime.provider as Record<string, unknown> | undefined;
    for (const key of Object.keys(section ?? {})) keys.add(`provider.${key}`);
    const profiles = section?.profiles as Record<string, { provider?: unknown }> | undefined;
    for (const [name, profile] of Object.entries(profiles ?? {})) {
      const provider = typeof profile?.provider === "string" ? profile.provider : null;
      if (provider) providers.set(provider, [...(providers.get(provider) ?? []), name]);
    }
  }
  for (const file of [join(taktHome(), "config.yaml"), join(cwd, ".takt", "config.yaml")]) {
    const config = readYamlFile(file);
    if (!config) continue;
    for (const key of Object.keys(config)) keys.add(key);
    if (typeof config.provider === "string" && !providers.has(config.provider)) providers.set(config.provider, ["config.yaml"]);
  }
  return { providers, keys };
}

// ---------------------------------------------------------------------------
// Running work

async function activeWork(context: HostContext, cwd: string): Promise<{ runners: string[]; tasks: string[] }> {
  const runners: string[] = [];
  const base = join(context.experimental_paths.dataDir, "runners");
  if (existsSync(base)) {
    for (const entry of readdirSync(base)) {
      const record = readJson<{ mode?: string; pid?: number }>(join(base, entry, "job.json")) ?? readJson<{ mode?: string; pid?: number }>(join(base, entry, "runner.json"));
      if (record?.pid && isAlive(record.pid)) runners.push(`takt ${record.mode ?? "run"}（pid ${record.pid}）`);
    }
  }
  const tasks: string[] = [];
  try {
    const result = await callTaktJson<{ tasks?: Array<{ status?: string; name?: string; slug?: string; ownerPid?: number | null }> }>(cwd, "takt_list_tasks", { limit: 50 }, AbortSignal.timeout(15_000));
    for (const task of result.tasks ?? []) {
      if (task.status === "running" && (task.ownerPid == null || isAlive(task.ownerPid))) tasks.push(String(task.name ?? task.slug ?? "task"));
    }
  } catch {
    // takt-mcp unavailable: the runner check above still applies.
  }
  return { runners, tasks };
}

// ---------------------------------------------------------------------------
// Status

interface HistoryEntry {
  at: string;
  from: string | null;
  to: string;
  ok: boolean;
}

function readHistory(context: HostContext): HistoryEntry[] {
  return readJson<HistoryEntry[]>(join(updateDir(context), "history.json")) ?? [];
}

export async function updateStatus(cwd: string, context: HostContext): Promise<UpdateStatus> {
  const root = findTaktRoot();
  const version = installedTaktVersion(root);
  const installs = await scanInstalls(cwd);
  const active = installs.find((install) => install.command === "takt" && install.active) ?? null;
  const npm = await npmInfo(root);
  const work = await activeWork(context, cwd);
  const state = readJson<UpdateState>(join(updateDir(context), "state.json"));

  let cannotUpdate: string | null = null;
  if (!root) cannotUpdate = tr("takt が PATH に見つかりません。", "takt was not found on PATH.");
  else if (active?.via === "mise") cannotUpdate = tr("mise が takt を管理しています。mise.toml のバージョンを変更して `mise install` を実行してください。", "mise manages takt. Change the version in mise.toml and run `mise install`.");
  else if (!npm.prefix) cannotUpdate = tr("npm のグローバル領域にインストールされたものではないため、ここからは更新できません（開発用のリンクなど）。", "This was not installed in the npm global location, so it cannot be updated from here (for example a development link).");
  else if (!prefixWritable(npm.prefix)) cannotUpdate = tr(`${npm.prefix} に書き込めません（権限が必要です）。`, `Cannot write to ${npm.prefix} (permission required).`);
  else if (npm.error) cannotUpdate = npm.error;
  else if (jobStatus(context, UPDATE_KIND, UPDATE_KEY, 1).running) cannotUpdate = tr("更新の処理が実行中です。", "An update is already running.");

  const history = readHistory(context);
  const lastToCurrent = [...history].reverse().find((entry) => entry.ok && entry.to === version && entry.from);
  return {
    root,
    version,
    binary: active?.path ?? null,
    installs,
    warnings: mismatchWarnings(installs),
    prefix: npm.prefix,
    npm: { path: npm.path, version: npm.version, error: npm.error },
    cannotUpdate,
    language: languageOf(cwd),
    activeWork: work,
    state,
    rollbackTo: lastToCurrent?.from ?? null,
  };
}

// ---------------------------------------------------------------------------
// Latest version (cached)

interface LatestCache {
  checkedAt: string;
  latest: string | null;
  versions: string[];
}

export async function updateCheck(cwd: string, refresh: boolean, context: HostContext): Promise<UpdateCheck> {
  void cwd;
  const installed = installedTaktVersion();
  const file = join(updateDir(context), "latest.json");
  const cached = readJson<LatestCache>(file);
  const fresh = cached && Date.now() - Date.parse(cached.checkedAt) < CHECK_TTL_MS;
  let data = cached;
  let error: string | null = null;
  if (refresh || !fresh) {
    try {
      const text = await fetchText("https://registry.npmjs.org/takt", "application/vnd.npm.install-v1+json");
      const doc = JSON.parse(text) as { "dist-tags"?: Record<string, string>; versions?: Record<string, unknown> };
      const versions = Object.keys(doc.versions ?? {})
        .filter((candidate) => parseVersion(candidate) !== null && !candidate.includes("-"))
        .sort(compareVersions)
        .slice(-20);
      data = { checkedAt: new Date().toISOString(), latest: doc["dist-tags"]?.latest ?? versions.at(-1) ?? null, versions };
      writeJson(file, data);
    } catch (cause) {
      error = tr(`npm レジストリに問い合わせられませんでした: ${errorMessage(cause)}`, `Could not query the npm registry: ${errorMessage(cause)}`);
    }
  }
  const latest = data?.latest ?? null;
  return {
    installed,
    latest,
    available: installed !== null && latest !== null && compareVersions(latest, installed) > 0,
    versions: data?.versions ?? [],
    checkedAt: data?.checkedAt ?? null,
    error,
  };
}

// ---------------------------------------------------------------------------
// Changelog between two versions

export async function updateChangelog(cwd: string, from: string, to: string, context: HostContext): Promise<Changelog> {
  const lang = languageOf(cwd);
  const path = lang === "ja" ? "docs/CHANGELOG.ja.md" : "CHANGELOG.md";
  const cacheFile = join(updateDir(context), `changelog-${lang}-${to}.md`);
  let markdown: string | null = null;
  let source: string | null = null;
  try {
    markdown = readFileSync(cacheFile, "utf8");
    source = `https://github.com/nrslib/takt/blob/v${to}/${path}`;
  } catch {
    // Not cached yet.
  }
  let error: string | null = null;
  if (markdown === null) {
    for (const ref of [`v${to}`, "main"]) {
      try {
        markdown = await fetchText(`https://raw.githubusercontent.com/nrslib/takt/${ref}/${path}`);
        source = `https://github.com/nrslib/takt/blob/${ref}/${path}`;
        if (ref !== "main") writeFileSync(cacheFile, markdown);
        break;
      } catch (cause) {
        error = tr(`変更履歴を取得できませんでした: ${errorMessage(cause)}`, `Could not fetch the changelog: ${errorMessage(cause)}`);
      }
    }
  }
  if (markdown === null) return { versions: [], source: null, lang, error };
  return { versions: parseChangelog(markdown, from, to, userSetup(cwd)), source, lang, error: null };
}

/** Breaking entries touching the user's setup, for the confirmation text. Exposed for tests. */
export { affectsOf };

// ---------------------------------------------------------------------------
// Update / rollback job

function stateFile(context: HostContext): string {
  return join(updateDir(context), "state.json");
}

export async function updateStart(
  input: { cwd: string; action: "update" | "rollback"; version: string; force: boolean },
  context: HostContext,
): Promise<{ ok: boolean; error: string | null; blockers: string[]; job: ReturnType<typeof jobStatus> | null }> {
  const fail = (error: string, blockers: string[] = []) => ({ ok: false, error, blockers, job: null });
  const status = await updateStatus(input.cwd, context);
  if (status.cannotUpdate) return fail(status.cannotUpdate);
  if (!status.prefix || !status.npm.path) return fail(tr("npm の場所を特定できませんでした。", "Could not locate npm."));
  if (status.version === input.version) return fail(tr(`すでに ${input.version} です。`, `Already on ${input.version}.`));
  const check = await updateCheck(input.cwd, false, context);
  if (check.versions.length > 0 && check.latest !== input.version && !check.versions.includes(input.version)) {
    return fail(tr(`${input.version} は npm にありません。`, `${input.version} is not on npm.`));
  }
  const blockers = [...status.activeWork.runners, ...status.activeWork.tasks.map((name) => tr(`実行中のタスク: ${name}`, `Running task: ${name}`))];
  if (blockers.length > 0 && !input.force) {
    return fail(tr("実行中の作業があります。終わってから更新するか、承知のうえで続けてください。", "There is work in progress. Update after it finishes, or continue if you accept that."), blockers);
  }
  const state: UpdateState = {
    action: input.action,
    from: status.version,
    to: input.version,
    startedAt: new Date().toISOString(),
    finishedAt: null,
    phase: "running",
    failedStep: null,
    checks: [],
    message: null,
  };
  const npm = { path: status.npm.path, prefix: status.prefix };
  try {
    // The job runs in the plugin's own folder: TAKT reads <cwd>/.takt/config.yaml as a project
    // config, so running it in the home directory would parse ~/.takt/config.yaml as one.
    // npm owns the install prefix; `takt update` then moves the managed SDKs to the versions the new TAKT pins.
    const job = startJob(context, {
      kind: UPDATE_KIND,
      key: UPDATE_KEY,
      mode: `${input.action} ${status.version ?? "?"} -> ${input.version}`,
      cwd: updateDir(context),
      script:
        'echo "== npm install" && "$2" install -g --prefix "$1" "takt@$3" --no-fund --no-audit --loglevel=error ' +
        '&& echo "== takt update" && "$1/bin/takt" update ' +
        '&& echo "== takt --version" && "$1/bin/takt" --version',
      args: [npm.prefix, npm.path, input.version],
      env: { NO_UPDATE_NOTIFIER: "1" },
      // Windows: npm and the freshly installed TAKT as their own JavaScript, no shell.
      windows: () => ({
        steps: [
          npmStep(
            npm.prefix,
            ["install", "-g", "--prefix", npm.prefix, `takt@${input.version}`, "--no-fund", "--no-audit", "--loglevel=error"],
            "== npm install",
          ),
          taktStepAt(join(npm.prefix, "node_modules", "takt"), ["update"], "== takt update"),
          taktStepAt(join(npm.prefix, "node_modules", "takt"), ["--version"], "== takt --version"),
        ],
      }),
    });
    writeJson(stateFile(context), state);
    return { ok: true, error: null, blockers, job };
  } catch (cause) {
    return fail(errorMessage(cause));
  }
}

function failedStepOf(lines: string[]): string | null {
  const step = [...lines].reverse().find((line) => line.startsWith("== "));
  if (!step) return null;
  if (step.includes("npm install")) return "npm";
  if (step.includes("takt update")) return "sdk";
  return "version";
}

/** `<agent> --self-check` of one of the plugin's chat agents (TAKT internals it relies on). */
async function selfCheck(agent = "takt-acp-bb"): Promise<UpdateCheckResult> {
  const label = `${agent} --self-check`;
  const id = agent === "takt-acp-bb" ? "self-check" : `self-check-${agent}`;
  let command: string | null = null;
  for (const dir of pathDirs()) {
    if (existsSync(join(dir, agent))) {
      command = join(dir, agent);
      break;
    }
  }
  if (!command) return { id, label, status: "skip", detail: tr(`${agent} が PATH にありません`, `${agent} is not on PATH`) };
  const result = await runCommand(command, ["--self-check"], { timeoutMs: 30_000 }).catch((cause: unknown) => ({ exitCode: -1, output: errorMessage(cause) }));
  const json = result.output
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith("{"))
    .at(-1);
  if (!json) return { id, label, status: "skip", detail: tr("--self-check に対応していないようです", "--self-check does not seem to be supported") };
  try {
    const parsed = JSON.parse(json) as { ok?: boolean; taktVersion?: string; errors?: unknown[] };
    const errors = (parsed.errors ?? []).map(String);
    if (parsed.ok === true && result.exitCode === 0) return { id, label, status: "ok", detail: tr(`TAKT ${parsed.taktVersion ?? "?"} を読み込めました`, `Loaded TAKT ${parsed.taktVersion ?? "?"}`) };
    return { id, label, status: "fail", detail: errors.slice(0, 4).join("\n") || tr("失敗しました", "Failed") };
  } catch {
    return { id, label, status: "skip", detail: tr("--self-check の出力を読み取れませんでした", "Could not read the --self-check output") };
  }
}

/** `takt --version` of the TAKT under an npm prefix (the one just updated), else of the installed TAKT. */
function versionCommand(prefix: string | null): { file: string; args: string[] } {
  if (!WINDOWS) {
    const binary = prefix && existsSync(join(prefix, "bin", "takt")) ? join(prefix, "bin", "takt") : "takt";
    return { file: binary, args: ["--version"] };
  }
  const root = prefix ? join(prefix, "node_modules", "takt") : null;
  return root && existsSync(join(root, "package.json")) ? { file: process.execPath, args: [taktEntry(root), "--version"] } : taktCommand("takt", ["--version"]);
}

async function runChecks(cwd: string, to: string, prefix: string | null): Promise<UpdateCheckResult[]> {
  const checks: UpdateCheckResult[] = [];
  const root = findTaktRoot();
  const installed = installedTaktVersion(root);

  // takt --version from the install that was just changed.
  const version = versionCommand(prefix);
  const versionRun = await runCommand(version.file, version.args, { timeoutMs: 30_000 }).catch((cause: unknown) => ({ exitCode: -1, output: errorMessage(cause) }));
  const reported = versionRun.output.trim().split("\n").at(-1) ?? "";
  checks.push({
    id: "version",
    label: "takt --version",
    status: versionRun.exitCode === 0 && reported === to ? "ok" : "fail",
    detail: versionRun.exitCode === 0 ? tr(`${reported}（期待: ${to}）`, `${reported} (expected: ${to})`) : reported,
  });
  if (installed && installed !== to) {
    checks.push({ id: "path", label: tr("PATH の takt", "takt on PATH"), status: "warn", detail: tr(`PATH の takt は ${installed} を指しています（更新した ${to} ではありません）`, `takt on PATH points to ${installed} (not the ${to} you updated to)`) });
  }

  // The schemas load in the new TAKT, and the user's own files still pass them.
  const files = [
    `runtime:${join(taktHome(), "runtime.yaml")}`,
    `runtime:${join(cwd, ".takt", "runtime.yaml")}`,
    `global:${join(taktHome(), "config.yaml")}`,
    `project:${join(cwd, ".takt", "config.yaml")}`,
  ];
  const run = await runTaktNode(CHECK_SCRIPT, files, undefined, 60_000);
  const parsed = parseJsonOutput<{
    schemas: Record<string, boolean | string>;
    files: Array<{ kind: string; path: string; exists: boolean; ok: boolean; error: string | null }>;
    yamlError?: string;
  }>(run);
  if (!parsed) {
    checks.push({ id: "schema", label: tr("設定の検証", "Config validation"), status: "fail", detail: run.error ?? (run.stderr.trim().split("\n").at(-1) || tr("検証を実行できませんでした", "Could not run validation")) });
  } else {
    const broken = Object.entries(parsed.schemas).filter(([, value]) => value !== true);
    checks.push({
      id: "schema",
      label: tr("設定スキーマの読み込み", "Loading config schema"),
      status: broken.length === 0 ? "ok" : "fail",
      detail: broken.length === 0 ? tr("runtime.yaml / config.yaml のスキーマを読み込めました", "Loaded the runtime.yaml / config.yaml schemas") : broken.map(([name, value]) => `${name}: ${String(value)}`).join("\n"),
    });
    for (const file of parsed.files) {
      if (!file.exists) continue;
      const label = `${file.kind === "runtime" ? "runtime.yaml" : "config.yaml"} (${file.path.startsWith(cwd) ? tr("プロジェクト", "project") : tr("全体", "global")})`;
      checks.push({ id: `file:${file.path}`, label, status: file.ok ? "ok" : "fail", detail: file.ok ? tr("新しい TAKT の検証に合格しました", "Passed validation by the new TAKT") : (file.error ?? "") });
    }
  }

  checks.push(await selfCheck());
  // TAKT Director / Manager chats attach to the daemon conversation with TAKT internals too.
  checks.push(await selfCheck("takt-director-acp-bb"));

  // A takt-mcp started now is the new version's.
  try {
    const result = await callTaktJson<{ workflows?: unknown[] }>(cwd, "takt_list_workflows", {}, AbortSignal.timeout(30_000));
    checks.push({ id: "mcp", label: tr("takt-mcp の再起動", "takt-mcp restart"), status: "ok", detail: tr(`新しいプロセスで workflow を ${result.workflows?.length ?? 0} 件読み込めました`, `Loaded ${result.workflows?.length ?? 0} workflow(s) in a new process`) });
  } catch (cause) {
    checks.push({ id: "mcp", label: tr("takt-mcp の再起動", "takt-mcp restart"), status: "fail", detail: errorMessage(cause) });
  }

  // Managed SDKs that are still behind.
  const sdk = await sdkStatus();
  const behind = sdk.providers.filter((row) => row.state === "stale").map((row) => row.provider);
  if (sdk.error) checks.push({ id: "sdk", label: tr("管理 SDK", "Managed SDK"), status: "skip", detail: sdk.error });
  else checks.push({ id: "sdk", label: tr("管理 SDK", "Managed SDK"), status: behind.length === 0 ? "ok" : "warn", detail: behind.length === 0 ? tr("導入済みの SDK は TAKT の固定版と一致しています", "Installed SDKs match the versions pinned by TAKT") : tr(`固定版より古い: ${behind.join(", ")}`, `Older than pinned: ${behind.join(", ")}`) });
  return checks;
}

let finalizing: ReturnType<typeof finalizeJob> | null = null;

/** The job's state; when the job has just ended, run the checks once and record the result. */
export function updateJob(cwd: string, context: HostContext) {
  // The page polls every couple of seconds while the checks run; they must run once.
  if (finalizing) return finalizing;
  const run = finalizeJob(cwd, context).finally(() => {
    if (finalizing === run) finalizing = null;
  });
  finalizing = run;
  return run;
}

async function finalizeJob(cwd: string, context: HostContext) {
  const job = jobStatus(context, UPDATE_KIND, UPDATE_KEY, 120);
  let state = readJson<UpdateState>(stateFile(context));
  if (state && state.phase === "running" && !job.running) {
    closeAllMcp();
    const installed = installedTaktVersion();
    const succeeded = job.exitCode === 0;
    const failedStep = succeeded ? null : failedStepOf(job.tail);
    const prefix = (await npmInfo(findTaktRoot())).prefix;
    const checks = installed ? await runChecks(cwd, state.to, prefix) : [];
    const installedNew = installed === state.to;
    const anyBad = checks.some((check) => check.status === "fail" || check.status === "warn");
    let phase: UpdateState["phase"];
    let message: string | null = null;
    if (succeeded && !anyBad) phase = "ok";
    else if (installedNew) {
      phase = "warn";
      message = succeeded
        ? tr("更新は完了しましたが、確認で気になる点があります。問題があれば元のバージョンに戻せます。", "The update finished, but the checks found something to look at. You can roll back to the previous version if there is a problem.")
        : failedStep === "sdk"
          ? tr("TAKT 本体は更新できましたが、管理 SDK の更新（takt update）が失敗しました。SDK 欄から個別に更新できます。", "TAKT itself was updated, but updating the managed SDKs (takt update) failed. You can update them one by one from the SDK section.")
          : tr("TAKT 本体は更新できましたが、途中の手順が失敗しました。", "TAKT itself was updated, but a later step failed.");
    } else {
      phase = "failed";
      message = failedStep === "npm" ? tr("npm でのインストールに失敗しました。TAKT は変わっていません。", "The npm install failed. TAKT is unchanged.") : tr("更新に失敗しました。", "The update failed.");
    }
    state = { ...state, phase, failedStep, checks, message, finishedAt: new Date().toISOString() };
    writeJson(stateFile(context), state);
    if (installedNew && state.from && state.from !== state.to) {
      const history = readHistory(context);
      history.push({ at: state.finishedAt as string, from: state.from, to: state.to, ok: phase !== "failed" });
      writeJson(join(updateDir(context), "history.json"), history.slice(-30));
    }
  }
  return { job, state };
}

// ---------------------------------------------------------------------------
// Managed SDKs

export async function sdkStatus(): Promise<{ providers: SdkRow[]; error: string | null }> {
  const run = await runTaktNode(SDK_SCRIPT, [], undefined, 60_000);
  const parsed = parseJsonOutput<{ providers: SdkRow[]; error: string | null }>(run);
  if (!parsed) return { providers: [], error: run.error ?? tr("管理 SDK の状態を読み取れませんでした", "Could not read the managed SDK status") };
  if (parsed.error) return { providers: [], error: tr(`このバージョンの TAKT では管理 SDK の状態を読み取れません（${parsed.error}）`, `This version of TAKT cannot report managed SDK status (${parsed.error})`) };
  return parsed;
}

export function sdkStart(input: { provider: string; action: "install" | "update" }, context: HostContext) {
  try {
    const args = [input.action, input.provider];
    const job = startJob(context, {
      kind: SDK_KIND,
      key: input.provider,
      mode: `${input.action} ${input.provider}`,
      cwd: updateDir(context),
      script: 'echo "== takt $1 $2" && takt "$1" "$2"',
      args,
      env: { NO_UPDATE_NOTIFIER: "1" },
      windows: () => ({ steps: [taktStep(args, `== takt ${input.action} ${input.provider}`)] }),
    });
    return { ok: true, error: null, job };
  } catch (cause) {
    return { ok: false, error: errorMessage(cause), job: null };
  }
}

export function sdkJob(provider: string, context: HostContext) {
  return { job: jobStatus(context, SDK_KIND, provider, 80) };
}
