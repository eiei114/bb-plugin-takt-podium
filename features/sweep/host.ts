// お掃除 (host side): find what TAKT itself left behind and delete what was chosen.
//
// Only what TAKT made is offered: its run logs and task records in .takt, its
// clones and its own named takt/* branches, temp dirs its code names (mkdtemp
// prefixes found in TAKT's code, the daemon's socket dirs), and its managed
// SDK generations. Files someone else put in .takt or the temp dirs are not.
//
// Every candidate passes the same guards: it is not part of an unfinished task
// (pending / running), no process has it open (lsof: open files and working
// directories), it is not a git worktree of the checkout, it was not touched
// lately (the chosen age, with a safety margin per kind), and it sits inside a
// place TAKT owns (.takt, the clone directory, the temp dirs, TAKT's config
// dir). sweep_run scans again with the same options and deletes only what that
// fresh scan still finds.
import { execFile } from "node:child_process";
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, type Stats } from "node:fs";
import { rm } from "node:fs/promises";
import { homedir, tmpdir, userInfo } from "node:os";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { parse as parseYaml } from "yaml";
import type { HostHandlersFor } from "../../lib/contract-kit.js";
import { childEnv, findTaktRoot, installedTaktVersion } from "../../lib/host-lib.js";
import { ATTACH_DIR } from "../attach/host.js";
import type { SweepCategory, SweepItem, SweepOptions, SweepRun, SweepScan, sweepHostMethods } from "./contract.js";
import { tr } from "../../lib/lang.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** Safety margins below which nothing goes, whatever age is chosen. */
const MARGIN = { recent: HOUR, temp: 6 * HOUR, day: DAY };

/** TAKT's branch names: takt/<YYYYMMDDTHHMM>[-slug] and takt/<issue>/<slug>. */
const TAKT_BRANCH = /^takt\/(\d{8}T\d{4}(-|$)|\d+\/)/;

type Obj = Record<string, unknown>;

interface TaskRecord {
  name: string;
  status: string;
  branch: string | null;
  worktreePath: string | null;
  taskDir: string | null;
  runSlugs: string[];
}

interface Found {
  item: SweepItem;
  /** Paths deleted for this item (all checked against the owned places). */
  paths: string[];
  /** A local branch deleted for this item. */
  branch?: string;
}

interface Context {
  root: string;
  takt: string;
  tasks: TaskRecord[];
  active: TaskRecord[];
  /** Real paths that a process has open (and every directory above them). */
  inUse: Set<string>;
  /** Git worktrees of the checkout (the checkout itself included). */
  worktrees: Set<string>;
  /** Places deletion may happen in. */
  owned: string[];
  cloneBases: string[];
  configDir: string;
  warnings: string[];
  now: number;
  /** Chosen age: only what was last changed longer ago than this. */
  olderThanMs: number;
}

// ---------------------------------------------------------------------------
// Small helpers

function run(command: string, args: string[], cwd?: string, timeoutMs = 30_000): Promise<{ code: number; stdout: string }> {
  return new Promise((done) => {
    execFile(command, args, { cwd, env: childEnv({ LC_ALL: "C" }), timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024 }, (error, stdout) => {
      const code = error ? (typeof (error as { code?: unknown }).code === "number" ? ((error as { code: number }).code) : 1) : 0;
      done({ code, stdout: String(stdout ?? "") });
    });
  });
}

const git = (root: string, args: string[]) => run("git", ["-C", root, ...args]);

function real(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

function stat(path: string): Stats | null {
  try {
    return lstatSync(path);
  } catch {
    return null;
  }
}

function list(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

/** Newest change of a directory and its direct entries (a dir's own mtime moves only when entries come and go). */
function lastTouched(path: string): number {
  const own = stat(path);
  if (!own) return 0;
  let newest = own.mtimeMs;
  if (own.isDirectory()) {
    for (const name of list(path).slice(0, 200)) {
      const child = stat(join(path, name));
      if (child && child.mtimeMs > newest) newest = child.mtimeMs;
    }
  }
  return newest;
}

/** Old enough: past the chosen age and past the kind's safety margin. */
function oldEnough(context: Context, touched: number, margin: number): boolean {
  return context.now - touched >= Math.max(context.olderThanMs, margin);
}

function inside(path: string, base: string): boolean {
  return path.startsWith(base.endsWith(sep) ? base : base + sep);
}

function str(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

// ---------------------------------------------------------------------------
// What is in use

function readTasks(takt: string, warnings: string[]): TaskRecord[] | null {
  const file = join(takt, "tasks.yaml");
  if (!existsSync(file)) return [];
  try {
    const parsed = parseYaml(readFileSync(file, "utf8")) as { tasks?: unknown } | null;
    const tasks = Array.isArray(parsed?.tasks) ? (parsed.tasks as Obj[]) : [];
    return tasks.map((task) => ({
      name: str(task.name) ?? "",
      status: str(task.status) ?? "pending",
      branch: str(task.branch),
      worktreePath: str(task.worktree_path),
      taskDir: str(task.task_dir),
      runSlugs: [str(task.run_slug), str(task.source_run_slug)].filter((slug): slug is string => slug !== null),
    }));
  } catch (error) {
    // Unreadable tasks.yaml: nothing tied to tasks can be judged, so none of it is offered.
    warnings.push(tr(`tasks.yaml を読めませんでした（タスクに関わるものは対象外にしました）: ${error instanceof Error ? error.message : String(error)}`, `Could not read tasks.yaml (anything tied to tasks was excluded): ${error instanceof Error ? error.message : String(error)}`));
    return null;
  }
}

/** Every path a process has open or works in, with all the directories above them. */
async function openPaths(warnings: string[]): Promise<Set<string>> {
  const result = new Set<string>();
  const { stdout } = await run("lsof", ["-n", "-P", "-w", "-Fn"], undefined, 20_000);
  if (stdout === "") warnings.push(tr("使用中のファイルを調べられませんでした（lsof）。ファイルやフォルダは消さずに残します。", "Could not check which files are in use (lsof). Files and folders are kept."));
  for (const line of stdout.split("\n")) {
    if (!line.startsWith("n/")) continue;
    let path = line.slice(1).replace(/ \(.*\)$/, "");
    while (path.length > 1 && !result.has(path)) {
      result.add(path);
      path = dirname(path);
    }
  }
  return result;
}

async function gitWorktrees(root: string): Promise<Set<string>> {
  const { stdout } = await git(root, ["worktree", "list", "--porcelain"]);
  const result = new Set<string>([real(root)]);
  for (const line of stdout.split("\n")) if (line.startsWith("worktree ")) result.add(real(line.slice("worktree ".length)));
  return result;
}

function configuredWorktreeDir(root: string, configDir: string): string | null {
  for (const file of [join(root, ".takt", "config.yaml"), join(configDir, "config.yaml")]) {
    try {
      const value = str((parseYaml(readFileSync(file, "utf8")) as Obj | null)?.worktree_dir);
      if (value) return isAbsolute(value) ? value : resolve(root, value);
    } catch {
      // Not there or not readable.
    }
  }
  return null;
}

/** The guard every deletion passes: inside an owned place, not the checkout, not a worktree, not open. */
function refusal(path: string, context: Context): string | null {
  const target = real(path);
  if (!context.owned.some((base) => inside(target, base))) return tr("TAKT の場所の外にあります", "Outside TAKT's locations");
  if (inside(target, context.root) && !inside(target, context.takt)) return tr("チェックアウトの中にあります", "Inside the checkout");
  for (const tree of context.worktrees) {
    if (target === tree || inside(tree, target)) return tr("git の worktree です", "A git worktree");
    if (tree !== context.root && inside(target, tree)) return tr("git の worktree の中にあります", "Inside a git worktree");
  }
  if (context.inUse.size === 0) return tr("使用中か確かめられませんでした（lsof）", "Could not check whether it is in use (lsof)");
  if (context.inUse.has(target)) return tr("使っているプロセスがあります", "A process is using it");
  return null;
}

// ---------------------------------------------------------------------------
// TAKT's temp dir names, read from TAKT's own code

const MKDTEMP = /mkdtemp(?:Sync)?\(/g;
const LITERAL = /(['"`])([A-Za-z0-9_.-]{2,})(?=\1|\$\{)/;
const tempPrefixCache = new Map<string, { at: number; prefixes: string[] }>();

function codeFiles(dir: string, extensions: RegExp, limit = 20_000): string[] {
  const files: string[] = [];
  const walk = (current: string) => {
    for (const name of list(current)) {
      if (files.length >= limit) return;
      if (name === "node_modules" || name === ".git") continue;
      const path = join(current, name);
      const info = stat(path);
      if (info?.isDirectory()) walk(path);
      else if (info?.isFile() && extensions.test(name)) files.push(path);
    }
  };
  walk(dir);
  return files;
}

/**
 * Prefixes TAKT passes to mkdtemp (in the installed TAKT, and in the
 * checkout's sources and tests when the checkout is TAKT itself). Only those
 * naming TAKT (containing "takt") and ending in a separator count: generic ones
 * such as ".tmp" are other tools' too.
 */
function taktTempPrefixes(root: string): string[] {
  const installed = findTaktRoot();
  let isTaktRepo = false;
  try {
    isTaktRepo = (JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { name?: unknown }).name === "takt";
  } catch {
    // Not a Node project.
  }
  const head = isTaktRepo ? (() => {
    try {
      return readFileSync(join(root, ".git", "HEAD"), "utf8").trim();
    } catch {
      return "";
    }
  })() : "";
  const key = `${installed ?? ""}@${installed ? installedTaktVersion(installed) ?? "" : ""}|${isTaktRepo ? `${root}@${head}` : ""}`;
  const cached = tempPrefixCache.get(key);
  if (cached && Date.now() - cached.at < 30 * MINUTE) return cached.prefixes;
  const files = [
    ...(installed ? codeFiles(join(installed, "dist"), /\.(c|m)?js$/) : []),
    ...(isTaktRepo ? ["src", "scripts", "e2e", "test", "tests"].flatMap((dir) => codeFiles(join(root, dir), /\.(m|c)?(ts|js)x?$/)) : []),
  ];
  const prefixes = new Set<string>();
  for (const file of files) {
    let text: string;
    try {
      text = readFileSync(file, "utf8");
    } catch {
      continue;
    }
    if (!text.includes("mkdtemp")) continue;
    for (const match of text.matchAll(MKDTEMP)) {
      const literal = LITERAL.exec(text.slice(match.index + match[0].length, match.index + match[0].length + 200));
      const prefix = literal?.[2];
      if (prefix && /takt/i.test(prefix) && /[-_.]$/.test(prefix)) prefixes.add(prefix);
    }
  }
  const result = [...prefixes].sort((a, b) => b.length - a.length);
  tempPrefixCache.set(key, { at: Date.now(), prefixes: result });
  return result;
}

// ---------------------------------------------------------------------------
// The scan

function item(category: SweepCategory, id: string, fields: Partial<SweepItem> & { label: string; where: string }): SweepItem {
  return { id: `${category}:${id}`, category, bytes: null, count: 1, touchedAt: null, defaultOn: true, note: null, blocked: null, ...fields };
}

function scanRuns(context: Context): Found[] {
  const referenced = new Set(context.tasks.flatMap((task) => task.runSlugs));
  const found: Found[] = [];
  const runs = join(context.takt, "runs");
  for (const slug of list(runs)) {
    if (referenced.has(slug)) continue;
    const path = join(runs, slug);
    if (!stat(path)?.isDirectory()) continue;
    const touched = Math.max(lastTouched(path), lastTouched(join(path, "logs")));
    if (!oldEnough(context, touched, MARGIN.recent)) continue;
    found.push({ item: item("runs", slug, { label: slug, where: path, touchedAt: touched, note: tr("タスク一覧に無い実行の記録", "Run record not in the task list"), blocked: refusal(path, context) }), paths: [path] });
  }
  return found;
}

function scanLeftovers(context: Context): Found[] {
  const found: Found[] = [];
  const add = (id: string, label: string, path: string, touched: number, note: string) =>
    found.push({ item: item("leftovers", id, { label, where: path, touchedAt: touched, note, blocked: refusal(path, context) }), paths: [path] });
  // Task specs no task points at any more.
  const taskDirs = new Set(context.tasks.map((task) => task.taskDir && basename(task.taskDir)).filter(Boolean));
  const tasksDir = join(context.takt, "tasks");
  for (const name of list(tasksDir)) {
    const path = join(tasksDir, name);
    const touched = lastTouched(path);
    if (taskDirs.has(name) || !stat(path)?.isDirectory() || !oldEnough(context, touched, MARGIN.day)) continue;
    add(`tasks/${name}`, `tasks/${name}`, path, touched, tr("tasks.yaml に無いタスクの仕様フォルダ", "Task spec folder not in tasks.yaml"));
  }
  // Images and videos this plugin saved for instructions (one folder per day).
  const attachments = join(context.takt, ATTACH_DIR);
  for (const day of list(attachments)) {
    const path = join(attachments, day);
    const touched = lastTouched(path);
    if (!/^\d{8}$/.test(day) || !oldEnough(context, touched, MARGIN.day)) continue;
    add(`${ATTACH_DIR}/${day}`, `${ATTACH_DIR}/${day}`, path, touched, tr("指示に添付した画像・動画（このプラグインが保存したもの）", "Images and videos attached to instructions (saved by this plugin)"));
  }
  // Clone records whose clone is gone.
  const metaDir = join(context.takt, "clone-meta");
  for (const name of list(metaDir)) {
    const path = join(metaDir, name);
    let clonePath: string | null = null;
    try {
      clonePath = str((JSON.parse(readFileSync(path, "utf8")) as Obj).clonePath);
    } catch {
      continue;
    }
    const touched = lastTouched(path);
    if (!clonePath || existsSync(clonePath) || !oldEnough(context, touched, MARGIN.recent)) continue;
    add(`clone-meta/${name}`, `clone-meta/${name}`, path, touched, tr("もう無い clone の記録", "Record of a clone that no longer exists"));
  }
  // Agent sessions of clones that are gone.
  const prefixes = context.cloneBases.map((base) => resolve(base).replace(/[/\\:]/g, "-") + "-");
  const sessionsDir = join(context.takt, "worktree-sessions");
  for (const name of list(sessionsDir)) {
    const encoded = name.replace(/\.json$/, "");
    const base = prefixes.find((prefix) => encoded.startsWith(prefix));
    if (!base) continue;
    const baseDir = context.cloneBases[prefixes.indexOf(base)]!;
    const path = join(sessionsDir, name);
    const touched = lastTouched(path);
    if (existsSync(join(baseDir, encoded.slice(base.length))) || !oldEnough(context, touched, MARGIN.recent)) continue;
    add(`worktree-sessions/${name}`, `worktree-sessions/${encoded.slice(base.length)}`, path, touched, tr("もう無い clone のエージェントのセッション", "Agent session of a clone that no longer exists"));
  }
  return found;
}

async function scanClones(context: Context): Promise<Found[]> {
  // The clones this project's TAKT records name: its tasks, its clone records.
  const known = new Map<string, { tasks: TaskRecord[]; extra: string[] }>();
  const add = (path: string, task?: TaskRecord, extra?: string) => {
    const key = resolve(path);
    const entry = known.get(key) ?? { tasks: [], extra: [] };
    if (task) entry.tasks.push(task);
    if (extra) entry.extra.push(extra);
    known.set(key, entry);
  };
  for (const task of context.tasks) if (task.worktreePath) add(task.worktreePath, task);
  const metaDir = join(context.takt, "clone-meta");
  for (const name of list(metaDir)) {
    try {
      const clonePath = str((JSON.parse(readFileSync(join(metaDir, name), "utf8")) as Obj).clonePath);
      if (clonePath) add(clonePath, undefined, join(metaDir, name));
    } catch {
      // Unreadable record: left alone.
    }
  }
  const sessionsDir = join(context.takt, "worktree-sessions");
  const sessionFiles = list(sessionsDir);
  const found: Found[] = [];
  for (const [path, { tasks, extra }] of known) {
    if (!stat(path)?.isDirectory()) continue;
    if (!context.cloneBases.some((base) => inside(real(path), real(base)))) continue;
    if (tasks.some((task) => task.status === "pending" || task.status === "running")) continue;
    const touched = lastTouched(path);
    if (!oldEnough(context, touched, MARGIN.recent)) continue;
    const retryable = tasks.find((task) => task.status !== "completed");
    const encoded = resolve(path).replace(/[/\\:]/g, "-");
    const sessions = sessionFiles.filter((name) => name === `${encoded}.json`).map((name) => join(sessionsDir, name));
    let note = tasks.length === 0 ? tr("どのタスクも使っていない clone", "Clone not used by any task") : tr("完了したタスクの clone", "Clone of a completed task");
    let defaultOn = true;
    if (retryable) {
      defaultOn = false;
      note = tr("失敗・中断したタスクの clone です（やり直しで使います）", "Clone of a failed or interrupted task (used when retrying)");
    } else {
      const status = await git(path, ["status", "--porcelain"]);
      const head = (await git(path, ["rev-parse", "HEAD"])).stdout.trim();
      const kept = head ? (await git(context.root, ["branch", "-a", "--contains", head])).stdout.trim() !== "" : false;
      if (status.code !== 0 || status.stdout.trim() !== "") {
        defaultOn = false;
        note = tr("コミットしていない変更があります", "Has uncommitted changes");
      } else if (!kept) {
        defaultOn = false;
        note = tr("元のリポジトリに無いコミットがあります（push 前かもしれません）", "Has commits missing from the original repository (maybe not pushed yet)");
      }
    }
    found.push({
      item: item("clones", path, { label: basename(path), where: path, touchedAt: touched, defaultOn, note, blocked: refusal(path, context) }),
      paths: [path, ...extra, ...sessions],
    });
  }
  return found;
}

/** Branches TAKT goals name: unfinished goals keep theirs; finished ones are only noted. */
function goalBranches(takt: string): { open: Set<string>; done: Set<string> } {
  const open = new Set<string>();
  const done = new Set<string>();
  const goals = join(takt, "goals");
  for (const id of list(goals)) {
    let goal: unknown;
    try {
      goal = JSON.parse(readFileSync(join(goals, id, "goal.json"), "utf8"));
    } catch {
      continue;
    }
    const target = (goal as Obj | null)?.status === "completed" ? done : open;
    const walk = (value: unknown, key: string) => {
      if (typeof value === "string") {
        if (/branch/i.test(key)) target.add(value);
      } else if (Array.isArray(value)) {
        for (const entry of value) walk(entry, key);
      } else if (value && typeof value === "object") {
        for (const [name, entry] of Object.entries(value)) walk(entry, name);
      }
    };
    walk(goal, "");
  }
  return { open, done };
}

async function scanBranches(context: Context): Promise<Found[]> {
  const refs = await git(context.root, ["for-each-ref", "refs/heads/takt/", "--format=%(refname:short)%09%(objectname)%09%(committerdate:unix)"]);
  if (refs.code !== 0) return [];
  const { stdout: trees } = await git(context.root, ["worktree", "list", "--porcelain"]);
  const checkedOut = new Set(trees.split("\n").filter((line) => line.startsWith("branch refs/heads/")).map((line) => line.slice("branch refs/heads/".length)));
  // A branch a task still lists stays: TAKT's own cleanup removes it with the task (and a PR may still be made from it).
  const taskBranches = new Set(context.tasks.map((task) => task.branch).filter(Boolean));
  const goals = goalBranches(context.takt);
  const head = (await git(context.root, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"])).stdout.trim() || "main";
  const found: Found[] = [];
  for (const line of refs.stdout.split("\n")) {
    const [branch, sha, unix] = line.split("\t");
    // Only names TAKT gives (takt/<time>-<slug>, takt/<issue>/<slug>); a takt/… named by hand is not TAKT's.
    if (!branch || !sha || !TAKT_BRANCH.test(branch) || checkedOut.has(branch) || taskBranches.has(branch) || goals.open.has(branch)) continue;
    const touched = Number(unix) * 1000;
    if (!oldEnough(context, touched, MARGIN.recent)) continue;
    const merged = (await git(context.root, ["merge-base", "--is-ancestor", sha, head])).code === 0;
    const remote = merged ? "" : (await git(context.root, ["branch", "-r", "--contains", sha])).stdout.trim();
    found.push({
      item: item("branches", branch, {
        label: branch,
        where: branch,
        touchedAt: touched,
        defaultOn: merged || remote !== "",
        note:
          (goals.done.has(branch) ? tr("完了した goal のブランチ・", "Branch of a completed goal · ") : "") +
          (merged ? tr(`${head} に取り込み済み`, `Merged into ${head}`) : remote ? tr(`コミットはリモートにもあります（${remote.split("\n")[0]!.trim()}）`, `Commits are also on the remote (${remote.split("\n")[0]!.trim()})`) : tr("どこにも push していないコミットがあります", "Has commits that were never pushed")),
      }),
      paths: [],
      branch,
    });
  }
  return found;
}

function tempLocations(): string[] {
  return [...new Set([real(tmpdir()), real("/tmp")])].filter((path) => existsSync(path));
}

function scanTemp(context: Context): Found[] {
  const uid = (() => {
    try {
      return userInfo().uid;
    } catch {
      return -1;
    }
  })();
  const prefixes = taktTempPrefixes(context.root);
  // mkdtemp adds six random characters to the prefix.
  const made = (name: string) => prefixes.some((prefix) => name.startsWith(prefix) && /^[A-Za-z0-9]{6}$/.test(name.slice(prefix.length)));
  // The daemon's socket dir for one TAKT config dir (/tmp/takt-<uid>-<hash>/manager.sock); empty ones are left from tests.
  const socketDir = new RegExp(`^takt-${uid}-[0-9a-f]{24}$`);
  const found: Found[] = [];
  for (const location of tempLocations()) {
    const groups = { mkdtemp: [] as string[], socket: [] as string[] };
    let kept = 0;
    let newest = 0;
    for (const name of list(location)) {
      const kind = made(name) ? "mkdtemp" : socketDir.test(name) && list(join(location, name)).length === 0 ? "socket" : null;
      if (!kind) continue;
      const path = join(location, name);
      const touched = lastTouched(path);
      if (!oldEnough(context, touched, MARGIN.temp) || refusal(path, context)) {
        kept += 1;
        continue;
      }
      newest = Math.max(newest, touched);
      groups[kind].push(path);
    }
    const paths = [...groups.mkdtemp, ...groups.socket];
    if (paths.length === 0) continue;
    const parts = [groups.mkdtemp.length > 0 ? tr(`TAKT のコードが作る一時フォルダ ${groups.mkdtemp.length} 件`, `${groups.mkdtemp.length} temp ${groups.mkdtemp.length === 1 ? "folder" : "folders"} made by TAKT code`) : "", groups.socket.length > 0 ? tr(`TAKT デーモンの空のソケット置き場 ${groups.socket.length} 件`, `${groups.socket.length} empty TAKT daemon socket ${groups.socket.length === 1 ? "folder" : "folders"}`) : ""].filter(Boolean);
    found.push({
      item: item("temp", location, {
        label: location,
        where: location,
        count: paths.length,
        touchedAt: newest || null,
        note: `${parts.join(tr("・", ", "))}${kept > 0 ? tr(`（使用中・新しいもの ${kept} 件は残します）`, ` (${kept} in use or recent kept)`) : ""}`,
      }),
      paths,
    });
  }
  return found;
}

/** Seconds each TAKT process has been running. */
async function taktProcessAges(): Promise<number[]> {
  const { stdout } = await run("ps", ["-axo", "etime=,command="]);
  const ages: number[] = [];
  for (const line of stdout.split("\n")) {
    const match = /^\s*(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)\s+(.*)$/.exec(line);
    if (!match || !/(^|[/\s])takt(-mcp)?(\s|$)|\/takt\/(dist|bin)\//.test(match[5]!)) continue;
    ages.push(Number(match[1] ?? 0) * 86_400 + Number(match[2] ?? 0) * 3_600 + Number(match[3]) * 60 + Number(match[4]));
  }
  return ages;
}

async function scanSdk(context: Context): Promise<Found[]> {
  const found: Found[] = [];
  const ages = await taktProcessAges();
  const oldest = ages.length > 0 ? context.now - Math.max(...ages) * 1000 : Infinity;
  for (const provider of list(context.configDir)) {
    const dir = join(context.configDir, provider);
    if (!stat(dir)?.isDirectory()) continue;
    const names = list(dir);
    if (!names.some((name) => name.startsWith("sdk-") || name.startsWith(".sdk-stage-"))) continue;
    // A publication in progress (or one to recover): TAKT owns this directory right now.
    if (names.includes(".sdk-publication.json")) continue;
    const current = stat(join(dir, "sdk"))?.isSymbolicLink() ? real(join(dir, "sdk")) : null;
    const previous = existsSync(join(dir, ".sdk-previous")) ? real(join(dir, ".sdk-previous")) : null;
    if (!current) continue;
    const publishedAt = stat(join(dir, "sdk"))?.mtimeMs ?? 0;
    for (const name of names) {
      if (!name.startsWith("sdk-") && !name.startsWith(".sdk-stage-")) continue;
      const path = join(dir, name);
      if (real(path) === current || real(path) === previous || !stat(path)?.isDirectory()) continue;
      const touched = lastTouched(path);
      if (!oldEnough(context, touched, MARGIN.day)) continue;
      const stale = oldest < publishedAt;
      found.push({
        item: item("sdk", `${provider}/${name}`, {
          label: `${provider}/${name}`,
          where: path,
          touchedAt: touched,
          defaultOn: !stale,
          note: name.startsWith(".sdk-stage-")
            ? tr("入れ替えの途中で残った作業フォルダ", "Work folder left over from a swap")
            : stale
              ? tr("今の世代より前から動いている TAKT があります（その TAKT を止めてからなら安全です）", "A TAKT older than the current generation is running (safe to delete after stopping it)")
              : tr(`使われていない古い世代（今は ${basename(current)}）`, `Unused old generation (current is ${basename(current)})`),
          blocked: refusal(path, context),
        }),
        paths: [path],
      });
    }
  }
  return found;
}

function scanCache(context: Context): Found[] {
  const path = join(context.takt, ".runtime", "npm");
  if (!stat(path)?.isDirectory()) return [];
  const running = context.active.some((task) => task.status === "running");
  return [
    {
      item: item("cache", ".runtime/npm", {
        label: ".runtime/npm",
        where: path,
        defaultOn: false,
        note: tr("TAKT の実行環境が使う npm のキャッシュです。消しても次の実行で取り直します（その分遅くなります）", "npm cache used by TAKT's runtime. It is re-fetched on the next run if deleted (making that run slower)"),
        blocked: running ? tr("実行中のタスクがあるあいだは消せません", "Cannot be deleted while a task is running") : refusal(path, context),
      }),
      paths: [path],
    },
  ];
}

async function measure(found: Found[]): Promise<void> {
  const paths = [...new Set(found.flatMap((entry) => entry.paths))];
  const sizes = new Map<string, number>();
  for (let index = 0; index < paths.length; index += 300) {
    const batch = paths.slice(index, index + 300);
    const { stdout } = await run("du", ["-sk", "--", ...batch], undefined, 120_000);
    for (const line of stdout.split("\n")) {
      const tab = line.indexOf("\t");
      if (tab > 0) sizes.set(line.slice(tab + 1), Number(line.slice(0, tab)) * 1024);
    }
  }
  for (const entry of found) {
    if (entry.paths.length === 0) continue;
    const known = entry.paths.filter((path) => sizes.has(path));
    entry.item.bytes = known.length === 0 ? null : known.reduce((sum, path) => sum + sizes.get(path)!, 0);
  }
}

async function scan(cwd: string, options: SweepOptions, withSizes: boolean): Promise<{ found: Found[]; activeTasks: number; warnings: string[]; context: Context }> {
  const root = real(cwd);
  const takt = join(root, ".takt");
  const warnings: string[] = [];
  const configDir = real(process.env.TAKT_CONFIG_DIR || join(homedir(), ".takt"));
  const tasks = readTasks(takt, warnings);
  const [inUse, worktrees] = await Promise.all([openPaths(warnings), gitWorktrees(root)]);
  const configured = configuredWorktreeDir(root, configDir);
  const cloneBases = [join(dirname(root), "takt-worktrees"), join(takt, "worktrees"), join(configDir, "worktrees"), ...(configured ? [configured] : [])].map(real);
  const context: Context = {
    root,
    takt,
    tasks: tasks ?? [],
    active: (tasks ?? []).filter((task) => task.status === "pending" || task.status === "running"),
    inUse,
    worktrees,
    owned: [takt, ...cloneBases, ...(options.machine ? [...tempLocations(), configDir] : [])],
    cloneBases,
    configDir,
    warnings,
    now: Date.now(),
    olderThanMs: options.olderThanDays * DAY,
  };
  const found: Found[] = [];
  // Without a readable tasks.yaml nothing tied to tasks is judged.
  if (tasks !== null) found.push(...scanRuns(context), ...scanLeftovers(context), ...(await scanClones(context)), ...(await scanBranches(context)));
  found.push(...scanCache(context));
  if (options.machine) found.push(...scanTemp(context), ...(await scanSdk(context)));
  if (withSizes) await measure(found);
  return { found, activeTasks: context.active.length, warnings, context };
}

// ---------------------------------------------------------------------------
// Handlers

export function sweepHostHandlers(): HostHandlersFor<typeof sweepHostMethods> {
  return {
    sweep_scan: async ({ cwd, machine, olderThanDays }): Promise<SweepScan> => {
      const { found, activeTasks, warnings } = await scan(cwd, { machine, olderThanDays }, true);
      return { items: found.map((entry) => entry.item), at: Date.now(), activeTasks, warnings };
    },
    sweep_run: async ({ cwd, machine, olderThanDays, ids }): Promise<SweepRun> => {
      // Scan again with the same range: only what is still junk now goes, through the same guards.
      const { found, context } = await scan(cwd, { machine, olderThanDays }, false);
      const byId = new Map(found.map((entry) => [entry.item.id, entry]));
      const result: SweepRun = { removed: [], skipped: [], errors: [] };
      for (const id of new Set(ids)) {
        const entry = byId.get(id);
        if (!entry) {
          result.skipped.push({ id, reason: tr("もう見つかりません（使い始めたか、すでに消えています）", "Not found anymore (it is now in use, or already gone)") });
          continue;
        }
        if (entry.item.blocked) {
          result.skipped.push({ id, reason: entry.item.blocked });
          continue;
        }
        try {
          if (entry.branch) {
            const deleted = await git(context.root, ["branch", "-D", entry.branch]);
            if (deleted.code !== 0) throw new Error(tr(`git branch -D ${entry.branch} が失敗しました`, `git branch -D ${entry.branch} failed`));
          }
          const failures: string[] = [];
          for (const path of entry.paths) {
            const refused = refusal(path, context);
            if (refused) {
              failures.push(`${path}: ${refused}`);
              continue;
            }
            await rm(path, { recursive: true, force: true, maxRetries: 2 }).catch((error: unknown) => failures.push(`${path}: ${error instanceof Error ? error.message : String(error)}`));
          }
          if (failures.length > 0) throw new Error(failures.slice(0, 5).join("\n") + (failures.length > 5 ? tr(`\n…ほか ${failures.length - 5} 件`, `\n…and ${failures.length - 5} more`) : ""));
          result.removed.push(id);
        } catch (error) {
          result.errors.push({ id, error: error instanceof Error ? error.message : String(error) });
        }
      }
      return result;
    },
  };
}
