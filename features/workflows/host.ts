import { spawn } from "node:child_process";
import { closeSync, existsSync, lstatSync, openSync, readdirSync, readFileSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { HostHandlersFor } from "../../lib/contract-kit.js";
import { callTaktJson, childEnv, hashKey, importTakt, stripAnsi, taktCommand, type HostContext } from "../../lib/host-lib.js";
import {
  FACET_TYPES,
  type CommandOutput,
  type FacetEntry,
  type FacetType,
  type RepertoirePackage,
  type WorkflowDetail,
  type WorkflowSourceName,
  type WorkflowStep,
  type WorkflowSummary,
  type workflowsHostMethods,
} from "./contract.js";
import { tr } from "../../lib/lang.js";
import { parseJsonOutput, runTaktNode } from "../update/takt-node.js";
import { installPreview, makerDelete, makerInstall, makerRead, makerStart, makerState, makerStop } from "./maker.js";

// ---------------------------------------------------------------------------
// TAKT internals (loaded from the installed dist/; every use is guarded)

type Obj = Record<string, unknown>;
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const SCOPE = /^@[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._-]*$/;
const GITHUB_SPEC = /^github:[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._-]*(@[A-Za-z0-9._/-]+)?$/;

// The full workflow list is loaded in a child process instead (WORKFLOWS_INDEX_SCRIPT below).
interface WorkflowResolverModule {
  loadWorkflowByIdentifier(identifier: string, cwd: string, options?: { resourceRoot?: string }): Obj | null;
}
interface CatalogModule {
  getFacetDirs(type: string, cwd: string): Array<{ dir: string; source: string }>;
  scanFacets(type: string, cwd: string): Array<{ name: string; description: string; source: string; overriddenBy?: string }>;
}
interface PathsModule {
  getRepertoireDir(): string;
}

const resolverModule = () => importTakt<WorkflowResolverModule>("infra/config/loaders/workflowResolver.js");
const catalogModule = () => importTakt<CatalogModule>("features/catalog/catalogFacets.js");

function globalDir(): string {
  return process.env.TAKT_CONFIG_DIR || join(homedir(), ".takt");
}

async function repertoireDir(): Promise<string> {
  try {
    return (await importTakt<PathsModule>("infra/config/paths.js")).getRepertoireDir();
  } catch {
    return join(globalDir(), "repertoire");
  }
}

function asSource(value: unknown): WorkflowSourceName | null {
  return value === "builtin" || value === "user" || value === "project" || value === "repertoire" ? value : null;
}

/** Where a workflow file resolves from, judged by its path. */
/**
 * The Workflow Maker result folder (.takt/make/<id>/) that holds `path`, or
 * null. TAKT reads such a workflow's facets only from inside that folder, so
 * it loads with the folder as its resource root.
 */
function makeRootOf(path: string, cwd: string): string | null {
  if (path === "" || !/\.ya?ml$/.test(path)) return null;
  const makeDir = join(cwd, ".takt", "make");
  const rel = relative(makeDir, resolve(path));
  if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) return null;
  const id = rel.split(sep)[0];
  return id ? join(makeDir, id) : null;
}

function sourceOfPath(path: string, cwd: string): WorkflowSourceName | null {
  if (path === "") return null;
  if (path.includes(`${sep}.takt${sep}repertoire${sep}`)) return "repertoire";
  if (path.startsWith(join(cwd, ".takt") + sep)) return "project";
  if (path.startsWith(globalDir() + sep)) return "user";
  if (path.includes(`${sep}builtins${sep}`)) return "builtin";
  return null;
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

// ---------------------------------------------------------------------------
// Workflows

/** How long TAKT may take to load every workflow (the host call allows a little more: see server.ts). */
const WORKFLOWS_INDEX_TIMEOUT_MS = 150_000;

/**
 * Every standalone workflow with its source, description and categories, as
 * JSON. Loading them all validates each workflow call by loading the callee
 * again from disk; on a Windows host that takes tens of seconds, and done in
 * the host worker it held up every other call (the inbox, other projects'
 * status) until it finished. So it runs in a short-lived Node process.
 */
const WORKFLOWS_INDEX_SCRIPT = `
import { join } from "node:path";
import { pathToFileURL } from "node:url";
const [root, cwd] = process.argv.slice(1);
const load = (path) => import(pathToFileURL(join(root, "dist", path)).href);
const resolver = await load("infra/config/loaders/workflowResolver.js");
const all = resolver.loadAllStandaloneWorkflowsWithSources(cwd);
const categories = new Map();
try {
  const mod = await load("infra/config/loaders/workflowCategories.js");
  const config = mod.getWorkflowCategories(cwd);
  const flatten = (nodes, prefix) => {
    for (const node of nodes) {
      const path = [...prefix, node.name];
      for (const workflow of node.workflows) categories.set(workflow, [...(categories.get(workflow) ?? []), path.join(" / ")]);
      flatten(node.children, path);
    }
  };
  if (config) flatten(mod.buildCategorizedWorkflows(all, config, mod.resolveIgnoredWorkflows(cwd)).categories, []);
} catch {
  // Categories are optional.
}
const workflows = [...all.entries()].map(([name, entry]) => ({
  name,
  description: typeof entry.config.description === "string" ? entry.config.description : "",
  source: entry.source,
  categories: categories.get(name) ?? [],
  callable: entry.config.subworkflow?.callable === true,
}));
process.stdout.write(JSON.stringify({ workflows }));
`;

async function workflowsIndex(cwd: string, signal: AbortSignal): Promise<{ workflows: WorkflowSummary[]; limited: boolean }> {
  const run = await runTaktNode(WORKFLOWS_INDEX_SCRIPT, [cwd], undefined, WORKFLOWS_INDEX_TIMEOUT_MS);
  const parsed = parseJsonOutput<{ workflows?: Array<{ name?: unknown; description?: unknown; source?: unknown; categories?: unknown; callable?: unknown }> }>(run);
  if (run.ok && Array.isArray(parsed?.workflows)) {
    const workflows: WorkflowSummary[] = parsed.workflows
      .map((entry) => ({
        name: text(entry.name),
        description: text(entry.description),
        source: asSource(entry.source),
        categories: Array.isArray(entry.categories) ? entry.categories.map(String) : [],
        callable: entry.callable === true,
      }))
      .filter((entry) => entry.name !== "")
      .sort((left, right) => left.name.localeCompare(right.name));
    return { workflows, limited: false };
  }
  // Fall back to takt-mcp's list: names and descriptions only.
  const workflows: WorkflowSummary[] = [];
  let offset = 0;
  for (let page = 0; page < 10; page += 1) {
    const response = await callTaktJson<{ workflows?: Array<{ name?: string; description?: string }>; nextOffset?: number | null }>(
      cwd,
      "takt_list_workflows",
      { limit: 50, offset },
      signal,
    );
    for (const item of response.workflows ?? []) {
      workflows.push({ name: String(item.name ?? ""), description: String(item.description ?? ""), source: null, categories: [], callable: false });
    }
    if (typeof response.nextOffset !== "number" || (response.workflows ?? []).length === 0) break;
    offset = response.nextOffset;
  }
  return { workflows: workflows.filter((item) => item.name !== ""), limited: true };
}

function describeCondition(condition: unknown): string {
  const record = (condition ?? {}) as Obj;
  switch (record.kind) {
    case "semantic":
      return text(record.label);
    case "when":
      return `when ${text(record.expression)}`;
    case "aggregate": {
      const targets = Array.isArray(record.targetConditions) ? (record.targetConditions as unknown[]).map(describeCondition).join(", ") : "";
      return `${text(record.aggregate)}: ${targets}`;
    }
    default:
      return typeof condition === "string" ? condition : JSON.stringify(condition ?? "");
  }
}

function rulesOf(step: Obj): Array<{ condition: string; next: string }> {
  const rules = Array.isArray(step.rules) ? (step.rules as Obj[]) : [];
  return rules.map((rule) => ({ condition: describeCondition(rule.condition), next: text(rule.next) }));
}

function notesOf(step: Obj): string[] {
  const notes: string[] = [];
  if (step.requiresUserInput === true) notes.push(tr("ユーザー入力を待つ", "Waits for user input"));
  if (step.wait) notes.push(tr("条件を待つ", "Waits for a condition"));
  if (step.edit === true) notes.push(tr("ファイルを編集できる", "Can edit files"));
  if (Array.isArray(step.outputContracts) && step.outputContracts.length > 0) {
    notes.push(tr("レポート", "Report") + `: ${(step.outputContracts as Obj[]).map((contract) => text(contract.name)).filter((name) => name !== "").join(", ")}`);
  }
  if (Array.isArray(step.systemInputs) && step.systemInputs.length > 0) {
    notes.push(tr("入力", "Input") + `: ${(step.systemInputs as Obj[]).map((input) => text(input.type)).filter((type) => type !== "").join(", ")}`);
  }
  return notes;
}

function simpleStep(step: Obj, callPaths: Map<string, string>): Omit<WorkflowStep, "children"> {
  const kind = text(step.kind);
  const parallel = step.parallel;
  const persona = text(step.persona) || text(step.personaDisplayName);
  let outKind: WorkflowStep["kind"] = "normal";
  if (kind === "workflow_call") outKind = "call";
  else if (kind === "system") outKind = "system";
  else if (Array.isArray(parallel)) outKind = "parallel";
  else if (parallel) outKind = "dynamic-parallel";
  else if (step.teamLeader) outKind = "team-leader";
  const name = text(step.name);
  const call = kind === "workflow_call" ? text(step.call) || null : null;
  return {
    name,
    description: text(step.description),
    kind: outKind,
    // A step without its own persona shows the step name as display name; hide that.
    persona: persona !== "" && persona !== name ? persona : null,
    rules: rulesOf(step),
    call,
    callPath: call !== null ? (callPaths.get(name) ?? null) : null,
    notes: notesOf(step),
  };
}

function toStep(step: Obj, callPaths: Map<string, string>): WorkflowStep {
  const parallel = step.parallel;
  let children: Obj[] = [];
  if (Array.isArray(parallel)) children = parallel as Obj[];
  else if (parallel && typeof parallel === "object") {
    const record = parallel as Obj;
    if (Array.isArray(record.fixed)) children = record.fixed as Obj[];
    else if (Array.isArray(record.steps)) children = record.steps as Obj[];
  }
  const base = simpleStep(step, callPaths);
  if (step.parallel && !Array.isArray(step.parallel)) {
    const record = step.parallel as Obj;
    if (record.pool) base.notes.push(tr("実行時に追加のレビュアーを選ぶ", "Picks extra reviewers at run time"));
  }
  return { ...base, children: children.map((child) => simpleStep(child, new Map())) };
}

/** takt-mcp's view of a workflow: its path and the resolved target of each call step. */
async function mcpView(cwd: string, name: string, signal: AbortSignal): Promise<{ path: string; description: string; steps: Obj[]; initialStep: string | null }> {
  const steps: Obj[] = [];
  let path = "";
  let description = "";
  let initialStep: string | null = null;
  let offset = 0;
  for (let page = 0; page < 10; page += 1) {
    const response = await callTaktJson<Obj>(cwd, "takt_get_workflow", { workflow: name, limit: 50, offset }, signal);
    path = text(response.path) || path;
    description = text(response.description) || description;
    initialStep = text(response.initialStep) || initialStep;
    const batch = Array.isArray(response.steps) ? (response.steps as Obj[]) : [];
    steps.push(...batch);
    if (typeof response.nextOffset !== "number" || batch.length === 0) break;
    offset = response.nextOffset;
  }
  return { path, description, steps, initialStep };
}

function safeIdentifier(name: string): void {
  if (name.startsWith("-")) throw new Error(`Invalid workflow: ${name}`);
  if (name.includes("/") || name.includes("\\")) {
    if (!/\.ya?ml$/.test(name) || name.includes("..")) throw new Error(`Invalid workflow path: ${name}`);
  }
}

async function workflowDetail(cwd: string, name: string, signal: AbortSignal): Promise<WorkflowDetail> {
  safeIdentifier(name);
  let view: Awaited<ReturnType<typeof mcpView>> | null = null;
  try {
    view = await mcpView(cwd, name, signal);
  } catch (error) {
    if (signal.aborted) throw error;
  }
  const callPaths = new Map<string, string>();
  for (const step of view?.steps ?? []) {
    const call = step.workflow_call as Obj | undefined;
    if (call && text(call.path) !== "") callPaths.set(text(step.name), text(call.path));
  }
  const path = view?.path || (name.includes("/") ? name : "");

  const makeRoot = makeRootOf(path || name, cwd);
  let config: Obj | null = null;
  try {
    config = (await resolverModule()).loadWorkflowByIdentifier(path || name, cwd, makeRoot ? { resourceRoot: makeRoot } : undefined);
  } catch {
    config = null;
  }
  if (config) {
    // A call by relative path (./sub.yaml), when takt-mcp did not say where it resolves.
    for (const step of Array.isArray(config.steps) ? (config.steps as Obj[]) : []) {
      const call = text(step.call);
      if (path !== "" && /^\.\.?\//.test(call) && /\.ya?ml$/.test(call) && !callPaths.has(text(step.name))) callPaths.set(text(step.name), resolve(dirname(path), call));
    }
    const sub = config.subworkflow as Obj | undefined;
    const monitors = Array.isArray(config.loopMonitors) ? (config.loopMonitors as Obj[]) : [];
    return {
      name: text(config.name) || name,
      path,
      // A Workflow Maker result is not installed anywhere yet.
      source: makeRoot ? null : sourceOfPath(path, cwd),
      description: text(config.description),
      initialStep: text(config.initialStep) || null,
      maxSteps: typeof config.maxSteps === "number" ? config.maxSteps : null,
      params: sub?.params && typeof sub.params === "object" ? Object.keys(sub.params as Obj) : [],
      callable: sub?.callable === true,
      steps: (Array.isArray(config.steps) ? (config.steps as Obj[]) : []).map((step) => toStep(step, callPaths)),
      loopMonitors: monitors.map((monitor) => ({
        cycle: Array.isArray(monitor.cycle) ? (monitor.cycle as unknown[]).map(String) : [],
        threshold: typeof monitor.threshold === "number" ? monitor.threshold : null,
      })),
      limited: false,
    };
  }
  if (!view) throw new Error(tr(`ワークフローを読み込めませんでした: ${name}`, `Could not load the workflow: ${name}`));
  // takt-mcp only: no personas, no max steps.
  const steps: WorkflowStep[] = view.steps.map((step) => {
    const kind = text(step.kind);
    const call = step.workflow_call as Obj | undefined;
    const rules = (Array.isArray(step.rules) ? (step.rules as Obj[]) : []).map((rule) => ({ condition: describeCondition(rule.condition), next: text(rule.next) }));
    return {
      name: text(step.name),
      description: text(step.description),
      kind: kind === "workflow_call" ? "call" : kind === "system" ? "system" : "normal",
      persona: null,
      rules,
      call: call ? text(call.name) || null : null,
      callPath: call ? text(call.path) || null : null,
      notes: [],
      children: [],
    };
  });
  return {
    name,
    path,
    source: sourceOfPath(path, cwd),
    description: view.description,
    initialStep: view.initialStep,
    maxSteps: null,
    params: [],
    callable: false,
    steps,
    loopMonitors: [],
    limited: true,
  };
}

// ---------------------------------------------------------------------------
// Running the takt CLI (never interactive: no TTY, stdin closed or a fixed answer)

/**
 * Run `takt` with stdout and stderr in one temp file (takt exits before a
 * piped stdout drains). `answers` is fed to the prompts takt asks on a pipe;
 * without it stdin is closed and a prompt falls back to its default (no).
 */
function runTakt(context: HostContext, args: string[], cwd: string, answers?: string, timeoutMs = 120_000): Promise<CommandOutput> {
  const file = join(context.experimental_paths.tempDir, `wf-${hashKey(`${args.join(" ")} ${cwd}`, 12)}-${Date.now()}.txt`);
  const fd = openSync(file, "w");
  // On Windows the takt entry runs under this Node: the .cmd shim cannot be spawned without a shell.
  const command = taktCommand("takt", args);
  return new Promise((resolve, reject) => {
    const child = spawn(command.file, command.args, {
      cwd,
      env: childEnv({ TAKT_NO_TTY: "1" }),
      stdio: [answers === undefined ? "ignore" : "pipe", fd, fd],
      signal: context.signal,
      windowsHide: true,
    });
    closeSync(fd);
    if (answers !== undefined && child.stdin) {
      child.stdin.on("error", () => undefined);
      child.stdin.end(answers);
    }
    const timer = setTimeout(() => child.kill("SIGTERM"), timeoutMs);
    const cleanup = () => {
      clearTimeout(timer);
      try {
        unlinkSync(file);
      } catch {
        // Already gone.
      }
    };
    child.on("error", (error) => {
      cleanup();
      reject(error);
    });
    child.on("close", (code) => {
      let output = "";
      try {
        output = stripAnsi(readFileSync(file, "utf8")).trim();
      } catch {
        // No output.
      }
      cleanup();
      resolve({ exitCode: code ?? 1, output: output.slice(-200_000) });
    });
  });
}

function checkTarget(target: string): string {
  const value = target.trim();
  if (value.startsWith("-")) throw new Error(`Invalid target: ${target}`);
  return value;
}

// ---------------------------------------------------------------------------
// Facets

function facetDirFor(dirs: Array<{ dir: string; source: string }>, source: string): string | null {
  return dirs.find((entry) => entry.source === source)?.dir ?? null;
}

async function repertoirePackageDirs(): Promise<Array<{ scope: string; dir: string }>> {
  const root = await repertoireDir();
  const packages: Array<{ scope: string; dir: string }> = [];
  if (!existsSync(root)) return packages;
  for (const owner of readdirSync(root)) {
    if (!owner.startsWith("@")) continue;
    const ownerDir = join(root, owner);
    if (!lstatSync(ownerDir).isDirectory()) continue;
    for (const repo of readdirSync(ownerDir)) {
      const dir = join(ownerDir, repo);
      if (lstatSync(dir).isDirectory()) packages.push({ scope: `${owner}/${repo}`, dir });
    }
  }
  return packages;
}

function listMarkdown(dir: string): string[] {
  try {
    return readdirSync(dir)
      .filter((file) => file.endsWith(".md"))
      .map((file) => file.slice(0, -3))
      .sort();
  } catch {
    return [];
  }
}

function firstHeading(path: string): string {
  try {
    const stat = lstatSync(path);
    if (stat.isSymbolicLink() || !stat.isFile()) return "";
    let firstLine = "";
    for (const line of readFileSync(path, "utf8").split("\n")) {
      if (line.startsWith("# ")) return line.slice(2).trim();
      if (firstLine === "" && line.trim() !== "") firstLine = line.trim();
    }
    return firstLine.slice(0, 200);
  } catch {
    return "";
  }
}

async function facetsList(cwd: string): Promise<FacetEntry[]> {
  const catalog = await catalogModule();
  const facets: FacetEntry[] = [];
  for (const type of FACET_TYPES) {
    for (const entry of catalog.scanFacets(type, cwd)) {
      const source = asSource(entry.source);
      if (source === null) continue;
      facets.push({ type, name: entry.name, description: entry.description, source, overriddenBy: asSource(entry.overriddenBy) });
    }
  }
  for (const pkg of await repertoirePackageDirs()) {
    for (const type of FACET_TYPES) {
      const dir = join(pkg.dir, "facets", type);
      for (const name of listMarkdown(dir)) {
        facets.push({ type, name: `${pkg.scope}/${name}`, description: firstHeading(join(dir, `${name}.md`)), source: "repertoire", overriddenBy: null });
      }
    }
  }
  return facets;
}

async function facetRead(cwd: string, type: FacetType, name: string, source: WorkflowSourceName): Promise<{ content: string; path: string }> {
  let dir: string | null;
  let base = name;
  if (source === "repertoire") {
    const match = /^(@[^/]+\/[^/]+)\/([^/]+)$/.exec(name);
    if (!match || !SCOPE.test(match[1]!)) throw new Error(`Invalid facet: ${name}`);
    dir = join(await repertoireDir(), match[1]!, "facets", type);
    base = match[2]!;
  } else {
    dir = facetDirFor((await catalogModule()).getFacetDirs(type, cwd), source);
  }
  if (!dir || !NAME.test(base)) throw new Error(`Invalid facet: ${name}`);
  const path = join(dir, `${base}.md`);
  const stat = lstatSync(path);
  if (stat.isSymbolicLink() || !stat.isFile()) throw new Error(`Not a regular file: ${path}`);
  if (stat.size > 1_000_000) throw new Error(`File too large: ${path}`);
  return { content: readFileSync(path, "utf8"), path };
}

// ---------------------------------------------------------------------------
// Repertoire

function yamlScalar(content: string, key: string): string {
  const match = new RegExp(`^${key}:\\s*(.+)$`, "m").exec(content);
  return match ? match[1]!.trim().replace(/^['"]|['"]$/g, "") : "";
}

async function repertoireList(): Promise<{ packages: RepertoirePackage[]; directory: string }> {
  const directory = await repertoireDir();
  const packages: RepertoirePackage[] = [];
  for (const pkg of await repertoirePackageDirs()) {
    const read = (file: string) => {
      try {
        return readFileSync(join(pkg.dir, file), "utf8");
      } catch {
        return "";
      }
    };
    const lock = read(".takt-repertoire-lock.yaml");
    const workflows = (() => {
      try {
        return readdirSync(join(pkg.dir, "workflows"))
          .filter((file) => /\.ya?ml$/.test(file))
          .map((file) => `${pkg.scope}/${file.replace(/\.ya?ml$/, "")}`)
          .sort();
      } catch {
        return [];
      }
    })();
    const facets = FACET_TYPES.flatMap((type) => listMarkdown(join(pkg.dir, "facets", type)).map((name) => ({ type, name })));
    packages.push({
      scope: pkg.scope,
      description: yamlScalar(read("takt-repertoire.yaml") || read(join(".takt", "takt-repertoire.yaml")), "description"),
      ref: yamlScalar(lock, "ref"),
      commit: yamlScalar(lock, "commit").slice(0, 7),
      workflows,
      facets,
    });
  }
  return { packages: packages.sort((left, right) => left.scope.localeCompare(right.scope)), directory };
}

// ---------------------------------------------------------------------------

const FACET_SINGULAR: Record<FacetType, string> = {
  personas: "persona",
  policies: "policy",
  knowledge: "knowledge",
  instructions: "instruction",
  "output-contracts": "output-contract",
};

export function workflowsHostHandlers(): HostHandlersFor<typeof workflowsHostMethods> {
  return {
    workflows_index: ({ cwd }, context) => workflowsIndex(cwd, context.signal),
    workflow_detail: ({ cwd, name }, context) => workflowDetail(cwd, name, context.signal),
    workflow_check: ({ cwd, kind, target }, context) => {
      const value = checkTarget(target);
      if (kind === "doctor") return runTakt(context, ["workflow", "doctor", ...(value === "" ? [] : [value])], cwd);
      if (value === "") throw new Error(tr("ワークフロー名を指定してください", "Specify a workflow name"));
      return runTakt(context, kind === "inspect" ? ["workflow", "inspect", value] : ["prompt", value], cwd);
    },
    workflow_eject: ({ cwd, name, facetType, global }, context) => {
      if (!NAME.test(name)) throw new Error(`Invalid name: ${name}`);
      const args = facetType === null ? ["eject", name] : ["eject", FACET_SINGULAR[facetType], name];
      if (global) args.push("--global");
      return runTakt(context, args, cwd);
    },
    facets_list: async ({ cwd }) => ({ facets: await facetsList(cwd) }),
    facet_read: ({ cwd, type, name, source }) => facetRead(cwd, type, name, source),
    repertoire_list: () => repertoireList(),
    // takt asks "install?" (and "overwrite?" for an installed package) on stdin;
    // the page has already confirmed, so both are answered yes.
    repertoire_add: ({ cwd, spec }, context) => {
      if (!GITHUB_SPEC.test(spec)) throw new Error(tr("github:owner/repo または github:owner/repo@ref の形で指定してください", "Use the form github:owner/repo or github:owner/repo@ref"));
      return runTakt(context, ["repertoire", "add", spec], cwd, "y\ny\n", 300_000);
    },
    repertoire_remove: ({ cwd, scope }, context) => {
      if (!SCOPE.test(scope)) throw new Error(tr("@owner/repo の形で指定してください", "Use the form @owner/repo"));
      return runTakt(context, ["repertoire", "remove", scope], cwd, "y\n");
    },
    workflow_init: async ({ cwd, name, description, steps, template, global }, context) => {
      const args = ["workflow", "init", name, "--steps", String(steps), "--template", template];
      if (description.trim() !== "") args.push("--description", description.trim());
      if (global) args.push("--global");
      const result = await runTakt(context, args, cwd);
      const created = /Created workflow scaffold: (.+)/.exec(result.output)?.[1]?.trim() ?? null;
      const path = result.exitCode === 0 ? (created ?? join(global ? globalDir() : join(cwd, ".takt"), "workflows", `${name}.yaml`)) : null;
      return { ...result, path: path ? path.split(sep).join("/") : null };
    },
    maker_state: ({ cwd }, context) => makerState(context, cwd),
    maker_start: ({ cwd, base, request }, context) => makerStart(context, cwd, base, request),
    maker_stop: ({ cwd }, context) => makerStop(context, cwd),
    maker_read: ({ cwd, id, file }, context) => makerRead(context, cwd, id, file),
    maker_install_preview: ({ cwd, id, global }) => installPreview(cwd, id, global),
    maker_install: ({ cwd, id, global, overwrite }, context) => makerInstall(context, cwd, id, global, overwrite),
    maker_delete: ({ cwd, id }, context) => makerDelete(context, cwd, id),
  };
}
