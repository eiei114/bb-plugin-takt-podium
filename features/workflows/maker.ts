// Making workflows from the page.
//
//   ひな形   `takt workflow init` (no AI): a scaffold in .takt/workflows/ or
//            ~/.takt/workflows/
//   AI      TAKT's Workflow Maker without its TUI (maker-worker.ts): the
//            result is a self-contained folder .takt/make/<timestamp>/ with the
//            same layout as .takt/ (workflows/, facets/<type>/, steps/…) and
//            relative references, which TAKT leaves for the person to copy
//   取り込む  copy that folder into .takt/ or ~/.takt/: files that exist with
//            other content are only replaced when asked (and kept as
//            <file>.bak.<timestamp>); a facet or workflow that would hide one
//            of the same name in a lower layer is pointed out first
import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { findTaktRoot, hashKey, importTakt, jobStatus, nodeStep, startJob, stopJob, type HostContext } from "../../lib/host-lib.js";
import { lang, tr } from "../../lib/lang.js";
import type { InstallFile, InstallPreview, MakerBase, MakerRun, MakerState } from "./contract.js";
import { MAKER_SOURCE } from "./maker-worker.js";

const KIND = "workflow-maker";
const RUN_ID = /^[0-9A-Za-z][0-9A-Za-z._-]*$/;
/** The folders of a Workflow Maker result (materializeWorkflowMakerArtifact), the same as in .takt/. */
const ARTIFACT_DIRS = ["workflows", "steps", "facet-pools", "facets", "schemas", "assets", "companions", "provider-options"];
const MAX_FILES = 500;
const MAX_READ = 400_000;

function dataDir(context: HostContext, cwd: string): string {
  const path = join(context.experimental_paths.dataDir, KIND, hashKey(cwd));
  mkdirSync(path, { recursive: true });
  return path;
}

const makeDir = (cwd: string) => join(cwd, ".takt", "make");
const globalDir = () => process.env.TAKT_CONFIG_DIR || join(homedir(), ".takt");
const slashed = (path: string) => path.split(sep).join("/");

function inside(root: string, path: string): boolean {
  const rel = relative(resolve(root), resolve(path));
  return rel !== "" && !rel.startsWith("..") && !rel.startsWith(sep) && !/^[A-Za-z]:/.test(rel);
}

function runFolder(cwd: string, id: string): string {
  if (!RUN_ID.test(id)) throw new Error(tr(`不正な成果物の名前です: ${id}`, `Invalid result name: ${id}`));
  const folder = join(makeDir(cwd), id);
  if (!existsSync(folder) || !lstatSync(folder).isDirectory()) throw new Error(tr(`.takt/make/${id} がありません`, `.takt/make/${id} does not exist`));
  return folder;
}

type SavedRun = Partial<MakerRun> & { reportDirectory?: string | null; updatedAt?: string };

function readSaved(file: string): SavedRun | null {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as SavedRun;
  } catch {
    return null;
  }
}

/** Regular files under the result's folders, relative and with forward slashes (no symlinks). */
function listFiles(root: string): string[] {
  const files: string[] = [];
  const walk = (dir: string) => {
    let names: string[] = [];
    try {
      names = readdirSync(dir).sort();
    } catch {
      return;
    }
    for (const name of names) {
      if (files.length >= MAX_FILES) return;
      const path = join(dir, name);
      const stat = lstatSync(path);
      if (stat.isSymbolicLink()) continue;
      if (stat.isDirectory()) walk(path);
      else if (stat.isFile()) files.push(slashed(relative(root, path)));
    }
  };
  for (const dir of ARTIFACT_DIRS) walk(join(root, dir));
  return files;
}

function reportsOf(cwd: string, saved: SavedRun | null): Array<{ name: string; path: string }> {
  const directory = saved?.reportDirectory;
  if (!directory || !existsSync(directory) || !inside(join(cwd, ".takt"), directory)) return [];
  try {
    return readdirSync(directory)
      .filter((name) => name.endsWith(".md"))
      .sort()
      .map((name) => ({ name, path: slashed(join(directory, name)) }));
  } catch {
    return [];
  }
}

function toRun(cwd: string, id: string | null, saved: SavedRun | null, live: boolean): MakerRun {
  const folder = id ? join(makeDir(cwd), id) : (saved?.artifactRoot ?? null);
  const files = folder && existsSync(folder) ? listFiles(folder) : [];
  const firstWorkflow = files.find((file) => file.startsWith("workflows/") && /\.ya?ml$/.test(file) && file.split("/").length === 2) ?? null;
  const rootWorkflowPath = saved?.rootWorkflowPath ?? (folder && firstWorkflow ? join(folder, firstWorkflow) : null);
  let phase: MakerRun["phase"] = saved?.phase ?? "unknown";
  // A run whose job is gone while it says it is still going was stopped (or crashed).
  if ((phase === "planning" || phase === "running") && !live) phase = "stopped";
  return {
    id: id ?? saved?.id ?? null,
    artifactRoot: folder ? slashed(folder) : null,
    workflowName: saved?.workflowName ?? (firstWorkflow ? basename(firstWorkflow).replace(/\.ya?ml$/, "") : null),
    rootWorkflowPath: rootWorkflowPath ? slashed(rootWorkflowPath) : null,
    base: saved?.base ?? null,
    request: saved?.request ?? null,
    phase,
    step: saved?.step ?? null,
    iteration: saved?.iteration ?? null,
    maxSteps: saved?.maxSteps ?? null,
    startedAt: saved?.startedAt ?? null,
    finishedAt: saved?.finishedAt ?? null,
    error: phase === "stopped" && !saved?.error ? tr("途中で止まりました", "It stopped partway") : (saved?.error ?? null),
    notes: Array.isArray(saved?.notes) ? saved.notes : [],
    reports: reportsOf(cwd, saved),
    files,
  };
}

export function makerState(context: HostContext, cwd: string): MakerState {
  const base = dataDir(context, cwd);
  const job = jobStatus(context, KIND, cwd, 20);
  const currentSaved = readSaved(join(base, "result.json"));
  let ids: string[] = [];
  try {
    ids = readdirSync(makeDir(cwd))
      .filter((name) => RUN_ID.test(name) && lstatSync(join(makeDir(cwd), name)).isDirectory())
      .sort()
      .reverse()
      .slice(0, 30);
  } catch {
    ids = [];
  }
  const runs = ids.map((id) => {
    const saved = readSaved(join(base, "runs", `${id}.json`));
    return toRun(cwd, id, saved, job.running && currentSaved?.id === id);
  });
  const current = currentSaved ? toRun(cwd, currentSaved.id ?? null, currentSaved, job.running) : null;
  return {
    running: job.running,
    current,
    runs,
    log: !job.running && current?.phase === "failed" ? job.tail.slice(-12) : [],
  };
}

export function makerStart(context: HostContext, cwd: string, base: MakerBase, request: string): { ok: boolean; message: string } {
  if (jobStatus(context, KIND, cwd, 1).running) return { ok: false, message: tr("このプロジェクトでは Workflow Maker が動いています。終わるか止めてから始めてください", "Workflow Maker is already running in this project. Wait for it or stop it first") };
  const root = findTaktRoot();
  if (!root) throw new Error(tr("takt が見つかりません（PATH を確認してください）", "takt not found (check your PATH)"));
  if (!existsSync(join(root, "dist", "features", "workflowMaker", "artifact.js"))) {
    return { ok: false, message: tr("この TAKT には Workflow Maker（takt make）がありません。TAKT を更新してください", "This TAKT has no Workflow Maker (takt make). Update TAKT") };
  }
  const dir = dataDir(context, cwd);
  const out = join(dir, "result.json");
  rmSync(out, { force: true });
  const inputFile = join(dir, "input.json");
  writeFileSync(inputFile, JSON.stringify({ uiLang: lang(), cwd, base, request, out, runsDir: join(dir, "runs") }));
  startJob(context, {
    kind: KIND,
    key: cwd,
    mode: "workflow-maker",
    cwd,
    script: 'exec node --input-type=module -e "$1"',
    args: [MAKER_SOURCE],
    windows: () => ({ steps: [nodeStep(MAKER_SOURCE)] }),
    env: { BB_TAKT_ROOT: root, BB_TAKT_INPUT_FILE: inputFile },
  });
  return { ok: true, message: tr("Workflow Maker を始めました。作成・レビュー・修正を AI が順に進めます（数分〜十数分）", "Started Workflow Maker. The AI creates, reviews and fixes in turn (a few to a dozen or so minutes)") };
}

export function makerStop(context: HostContext, cwd: string): { ok: boolean; message: string } {
  const job = stopJob(context, KIND, cwd);
  return { ok: true, message: job.running ? tr("止めています…", "Stopping…") : tr("止めました", "Stopped") };
}

/** A file of the result (`workflows/x.yaml`), or one of its run's reports (`report/<name>.md`). */
export function makerRead(context: HostContext, cwd: string, id: string, file: string): { content: string; path: string } {
  const folder = runFolder(cwd, id);
  let path: string;
  if (file.startsWith("report/")) {
    const saved = readSaved(join(dataDir(context, cwd), "runs", `${id}.json`));
    const report = reportsOf(cwd, saved).find((entry) => entry.name === file.slice("report/".length));
    if (!report) throw new Error(tr(`レポートがありません: ${file}`, `No such report: ${file}`));
    path = report.path;
  } else {
    path = join(folder, file);
    if (!inside(folder, path) || !listFiles(folder).includes(slashed(relative(folder, path)))) throw new Error(tr(`成果物にないファイルです: ${file}`, `Not a file of the result: ${file}`));
  }
  const content = readFileSync(path, "utf8");
  return { content: content.length > MAX_READ ? `${content.slice(0, MAX_READ)}\n…` : content, path: slashed(path) };
}

// ---------------------------------------------------------------------------
// Installing a result

interface CatalogModule {
  getFacetDirs(type: string, cwd: string): Array<{ dir: string; source: string }>;
}

function sameContent(left: string, right: string): boolean {
  try {
    return readFileSync(left).equals(readFileSync(right));
  } catch {
    return false;
  }
}

interface ConfigModule {
  getBuiltinWorkflowsDir(lang: unknown): string;
  resolveWorkflowConfigValue(cwd: string, key: string): unknown;
}

/**
 * The nearest layer below the target that holds a file of the same name, which
 * the installed file would hide: facets through TAKT's catalog (it lists the
 * layers lowest first), workflows by folder.
 */
async function lowerLayer(cwd: string, file: string, global: boolean): Promise<{ layer: "user" | "builtin"; path: string } | null> {
  const parts = file.split("/");
  const wanted: Array<"user" | "builtin"> = global ? ["builtin"] : ["user", "builtin"];
  const candidates: Array<{ layer: "user" | "builtin"; path: string }> = [];
  try {
    if (parts[0] === "facets" && parts.length === 3) {
      const catalog = await importTakt<CatalogModule>("features/catalog/catalogFacets.js");
      for (const entry of catalog.getFacetDirs(parts[1]!, cwd).reverse()) {
        if (wanted.includes(entry.source as "user" | "builtin")) candidates.push({ layer: entry.source as "user" | "builtin", path: join(entry.dir, parts[2]!) });
      }
    } else if (parts[0] === "workflows" && parts.length === 2) {
      if (wanted.includes("user")) candidates.push({ layer: "user", path: join(globalDir(), "workflows", parts[1]!) });
      const config = await importTakt<ConfigModule>("infra/config/index.js");
      candidates.push({ layer: "builtin", path: join(config.getBuiltinWorkflowsDir(config.resolveWorkflowConfigValue(cwd, "language")), parts[1]!) });
    }
  } catch {
    return null;
  }
  return candidates.find((entry) => existsSync(entry.path)) ?? null;
}

export async function installPreview(cwd: string, id: string, global: boolean): Promise<InstallPreview> {
  const folder = runFolder(cwd, id);
  const target = global ? globalDir() : join(cwd, ".takt");
  const files: InstallFile[] = [];
  for (const file of listFiles(folder)) {
    const destination = join(target, file);
    const status: InstallFile["status"] = !existsSync(destination) ? "new" : sameContent(join(folder, file), destination) ? "same" : "changed";
    let shadows: InstallFile["shadows"] = null;
    if (status === "new") {
      const lower = await lowerLayer(cwd, file, global);
      if (lower) shadows = { layer: lower.layer, same: sameContent(join(folder, file), lower.path) };
    }
    files.push({ path: file, status, shadows });
  }
  return { target: slashed(target), files };
}

function timestamp(): string {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
}

export async function makerInstall(context: HostContext, cwd: string, id: string, global: boolean, overwrite: boolean) {
  if (jobStatus(context, KIND, cwd, 1).running && readSaved(join(dataDir(context, cwd), "result.json"))?.id === id) {
    return { ok: false, message: tr("まだ作成中です。終わってから取り込んでください", "It is still being made. Install it once it finishes"), written: [], backups: [] };
  }
  const folder = runFolder(cwd, id);
  const preview = await installPreview(cwd, id, global);
  const changed = preview.files.filter((file) => file.status === "changed");
  if (changed.length > 0 && !overwrite) {
    return { ok: false, message: tr(`内容の違う同名ファイルが ${changed.length} 件あります。上書きを確認してから取り込んでください`, `${changed.length} file(s) of the same name have other content. Confirm overwriting them first`), written: [], backups: [] };
  }
  const written: string[] = [];
  const backups: string[] = [];
  const stamp = timestamp();
  for (const file of preview.files) {
    if (file.status === "same") continue;
    const destination = join(preview.target, file.path);
    mkdirSync(dirname(destination), { recursive: true });
    if (file.status === "changed") {
      const backup = `${destination}.bak.${stamp}`;
      copyFileSync(destination, backup);
      backups.push(slashed(backup));
    }
    copyFileSync(join(folder, file.path), destination);
    written.push(file.path);
  }
  const where = global ? "~/.takt" : ".takt";
  return {
    ok: true,
    message:
      written.length === 0
        ? tr(`${where} にはすでに同じ内容があります`, `${where} already has the same content`)
        : tr(`${where} に ${written.length} 件を取り込みました${backups.length > 0 ? `（上書きした ${backups.length} 件は .bak として残しています）` : ""}`, `Installed ${written.length} file(s) into ${where}${backups.length > 0 ? ` (the ${backups.length} replaced are kept as .bak)` : ""}`),
    written,
    backups,
  };
}

export function makerDelete(context: HostContext, cwd: string, id: string): { ok: boolean; message: string } {
  const dir = dataDir(context, cwd);
  if (jobStatus(context, KIND, cwd, 1).running && readSaved(join(dir, "result.json"))?.id === id) {
    return { ok: false, message: tr("作成中のものは消せません。先に止めてください", "It is still being made. Stop it first") };
  }
  const folder = runFolder(cwd, id);
  rmSync(folder, { recursive: true, force: true });
  rmSync(join(dir, "runs", `${id}.json`), { force: true });
  return { ok: true, message: tr(`.takt/make/${id} を削除しました`, `Deleted .takt/make/${id}`) };
}
