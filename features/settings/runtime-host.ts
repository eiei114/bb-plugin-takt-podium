// Host-side helpers for the Settings tab: runtime.yaml, Pi models, Pi packages.
//
// runtime.yaml is validated with the installed TAKT's own schema before it is
// written, and the previous file is kept as runtime.yaml.bak.<timestamp>.
// Edits go through a YAML document, so comments and sections the page does not
// edit survive.
import { execFile, execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { isMap, parse as parseYaml, parseDocument } from "yaml";
import type { PiModel, PiPackage, RuntimeFile, RuntimeOp, RuntimeScope } from "./contract.js";
import { validateAgainstTakt } from "./validate.js";
import { tr } from "../../lib/lang.js";

// ---------------------------------------------------------------------------
// runtime.yaml

export function runtimePath(cwd: string, scope: RuntimeScope): string {
  return scope === "global" ? join(homedir(), ".takt", "runtime.yaml") : join(cwd, ".takt", "runtime.yaml");
}

interface SafeParser {
  safeParse(value: unknown): { success: true } | { success: false; error: { issues: Array<{ path: PropertyKey[]; message: string }> } };
}

let validatorPromise: Promise<SafeParser | null> | null = null;

function findTaktRoot(): string | null {
  try {
    const bin = execFileSync("/bin/sh", ["-c", "command -v takt"], { encoding: "utf8" }).trim();
    let dir = dirname(realpathSync(bin));
    while (dir !== dirname(dir)) {
      if (existsSync(join(dir, "dist", "infra", "config", "runtime-provider", "schema.js"))) return dir;
      dir = dirname(dir);
    }
  } catch {
    // No takt on PATH.
  }
  return null;
}

/** TAKT's RuntimeProviderFileSchema from the installed package, or null when it cannot be loaded. */
function loadValidator(): Promise<SafeParser | null> {
  validatorPromise ??= (async () => {
    const root = findTaktRoot();
    if (!root) return null;
    try {
      const url = pathToFileURL(join(root, "dist", "infra", "config", "runtime-provider", "schema.js")).href;
      const module = (await import(/* @vite-ignore */ url)) as { RuntimeProviderFileSchema?: SafeParser };
      return module.RuntimeProviderFileSchema ?? null;
    } catch {
      return null;
    }
  })();
  return validatorPromise;
}

export async function validateRuntimeText(text: string): Promise<RuntimeFile["validation"]> {
  let raw: unknown;
  try {
    raw = parseYaml(text);
  } catch (error) {
    return { ok: false, error: `YAML: ${error instanceof Error ? error.message : String(error)}`, warning: null };
  }
  if (raw === null || raw === undefined) return { ok: true, error: null, warning: null };
  // A fresh process reads the schema as it is on disk now (see validate.ts).
  const checked = await validateAgainstTakt("runtime", raw);
  if (checked.loaded) return { ok: checked.ok, error: checked.error, warning: null };
  const validator = await loadValidator();
  if (!validator) {
    return { ok: true, error: null, warning: tr("TAKT の検証機能を読み込めなかったため、YAML の書式だけを確認しました。", "Could not load TAKT's validation, so only the YAML syntax was checked.") };
  }
  const result = validator.safeParse(raw);
  if (result.success) return { ok: true, error: null, warning: null };
  const issues = result.error.issues
    .slice(0, 8)
    .map((issue) => `${issue.path.map(String).join(".") || "(root)"}: ${issue.message}`);
  return { ok: false, error: issues.join("\n"), warning: null };
}

export async function readRuntime(cwd: string, scope: RuntimeScope): Promise<RuntimeFile> {
  const path = runtimePath(cwd, scope);
  const exists = existsSync(path);
  const text = exists ? readFileSync(path, "utf8") : "";
  let data: unknown = null;
  try {
    data = text === "" ? null : parseYaml(text);
  } catch {
    data = null;
  }
  return { path, exists, text, data, validation: await validateRuntimeText(text) };
}

function timestamp(): string {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
}

export async function saveRuntime(cwd: string, scope: RuntimeScope, text: string) {
  const path = runtimePath(cwd, scope);
  const validation = await validateRuntimeText(text);
  if (!validation.ok) {
    return { ok: false, error: validation.error, path, backup: null, file: null };
  }
  mkdirSync(dirname(path), { recursive: true });
  let backup: string | null = null;
  if (existsSync(path)) {
    backup = `${path}.bak.${timestamp()}`;
    copyFileSync(path, backup);
  }
  writeFileSync(path, text.endsWith("\n") ? text : `${text}\n`);
  return { ok: true, error: null, path, backup, file: await readRuntime(cwd, scope) };
}

// ---------------------------------------------------------------------------
// References between profiles, pools and assignments
//
// TAKT checks these when it compiles runtime.yaml (and fails the run), but its
// file schema does not. Edits made here must not leave one dangling.

interface Ref {
  path: Array<string | number>;
  kind: "profile" | "pool" | "assignment";
  name: string;
}

type Plain = Record<string, unknown>;

function plain(value: unknown): Plain {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Plain) : {};
}

function collectAssignmentRefs(refs: Ref[], base: Array<string | number>, assignment: unknown, allowPool: boolean): void {
  const value = plain(assignment);
  if (typeof value.profile === "string") refs.push({ path: [...base, "profile"], kind: "profile", name: value.profile });
  if (allowPool && typeof value.pool === "string") refs.push({ path: [...base, "pool"], kind: "pool", name: value.pool });
  if (Array.isArray(value.ladder)) {
    value.ladder.forEach((name, index) => {
      if (typeof name === "string") refs.push({ path: [...base, "ladder", index], kind: "profile", name });
    });
  }
}

function collectTargetRefs(refs: Ref[], base: Array<string | number>, targets: unknown): void {
  const value = plain(targets);
  for (const kind of ["personas", "tags", "steps", "internal_agents", "companions"]) {
    for (const [name, assignment] of Object.entries(plain(value[kind]))) {
      collectAssignmentRefs(refs, [...base, kind, name], assignment, kind !== "companions");
    }
  }
}

export function collectRefs(provider: unknown): Ref[] {
  const refs: Ref[] = [];
  const section = plain(provider);
  const base = ["provider"];
  const defaults = plain(section.defaults);
  collectAssignmentRefs(refs, [...base, "defaults"], defaults, false);
  if (typeof defaults.assignment === "string") refs.push({ path: [...base, "defaults", "assignment"], kind: "assignment", name: defaults.assignment });
  collectTargetRefs(refs, [...base, "targets"], section.targets);
  for (const [name, set] of Object.entries(plain(section.assignments))) {
    const value = plain(set);
    collectAssignmentRefs(refs, [...base, "assignments", name, "defaults"], value.defaults, false);
    collectTargetRefs(refs, [...base, "assignments", name, "targets"], value.targets);
  }
  const routing = plain(section.auto_routing);
  if (typeof routing.router_profile === "string") refs.push({ path: [...base, "auto_routing", "router_profile"], kind: "profile", name: routing.router_profile });
  for (const [poolName, pool] of Object.entries(plain(routing.pools))) {
    const value = plain(pool);
    if (Array.isArray(value.candidates)) {
      value.candidates.forEach((candidate, index) => {
        const name = plain(candidate).profile;
        if (typeof name === "string") refs.push({ path: [...base, "auto_routing", "pools", poolName, "candidates", index, "profile"], kind: "profile", name });
      });
    }
    if (typeof value.fallback_profile === "string") refs.push({ path: [...base, "auto_routing", "pools", poolName, "fallback_profile"], kind: "profile", name: value.fallback_profile });
  }
  for (const [name, profile] of Object.entries(plain(section.profiles))) {
    const extendsName = plain(profile).extends;
    if (typeof extendsName === "string") refs.push({ path: [...base, "profiles", name, "extends"], kind: "profile", name: extendsName });
  }
  return refs;
}

function otherScopeNames(cwd: string, scope: RuntimeScope): { profiles: Set<string>; pools: Set<string>; assignments: Set<string> } {
  const other = runtimePath(cwd, scope === "global" ? "project" : "global");
  const names = { profiles: new Set<string>(), pools: new Set<string>(), assignments: new Set<string>() };
  try {
    const provider = plain(plain(parseYaml(readFileSync(other, "utf8"))).provider);
    for (const name of Object.keys(plain(provider.profiles))) names.profiles.add(name);
    for (const name of Object.keys(plain(plain(provider.auto_routing).pools))) names.pools.add(name);
    for (const name of Object.keys(plain(provider.assignments))) names.assignments.add(name);
  } catch {
    // No other file, or it does not parse: nothing to borrow names from.
  }
  return names;
}

/** References in `provider` that name nothing, given names the other scope's file also provides. */
function danglingRefs(provider: unknown, borrowed: ReturnType<typeof otherScopeNames>): string[] {
  const section = plain(provider);
  const profiles = new Set([...Object.keys(plain(section.profiles)), ...borrowed.profiles]);
  const pools = new Set([...Object.keys(plain(plain(section.auto_routing).pools)), ...borrowed.pools]);
  const assignments = new Set([...Object.keys(plain(section.assignments)), ...borrowed.assignments]);
  const known = { profile: profiles, pool: pools, assignment: assignments };
  const label = { profile: tr("プロファイル", "profile"), pool: tr("プール", "pool"), assignment: "assignment" };
  return collectRefs(provider)
    .filter((ref) => !known[ref.kind].has(ref.name))
    .map((ref) => tr(`${ref.path.join(".")}: ${label[ref.kind]} "${ref.name}" が見つかりません`, `${ref.path.join(".")}: ${label[ref.kind]} "${ref.name}" not found`));
}

function renameProfileRefs(document: ReturnType<typeof parseDocument>, from: string, to: string): void {
  const provider = (document.toJS() as Plain).provider;
  for (const ref of collectRefs(provider)) {
    if (ref.kind === "profile" && ref.name === from) document.setIn(ref.path, to);
  }
}

function pruneEmpty(document: ReturnType<typeof parseDocument>, path: string[]): void {
  const node = document.getIn(path, true);
  if (isMap(node) && node.items.length === 0) {
    document.deleteIn(path);
    if (path.length > 2) pruneEmpty(document, path.slice(0, -1));
  }
}

const ASSIGNMENT_KINDS = new Set(["personas", "tags", "steps", "internal_agents"]);

function applyOp(document: ReturnType<typeof parseDocument>, op: RuntimeOp): void {
  switch (op.op) {
    case "setProfile":
      document.setIn(["provider", "profiles", op.name], document.createNode(op.profile));
      break;
    case "deleteProfile":
      document.deleteIn(["provider", "profiles", op.name]);
      break;
    case "renameProfile": {
      const node = document.getIn(["provider", "profiles", op.from], true);
      if (node === undefined) break;
      document.deleteIn(["provider", "profiles", op.from]);
      document.setIn(["provider", "profiles", op.to], node);
      renameProfileRefs(document, op.from, op.to);
      break;
    }
    case "setDefaultProfile": {
      // defaults names exactly one of profile / ladder / assignment.
      const defaults = document.getIn(["provider", "defaults"], true);
      if (isMap(defaults)) {
        defaults.delete("ladder");
        defaults.delete("assignment");
        defaults.set("profile", op.name);
      } else {
        document.setIn(["provider", "defaults"], document.createNode({ profile: op.name }));
      }
      break;
    }
    case "setTarget": {
      if (!ASSIGNMENT_KINDS.has(op.kind)) throw new Error(tr(`未対応の割り当て先です: ${op.kind}`, `Unsupported assignment target: ${op.kind}`));
      const forms = [op.assignment.profile, op.assignment.pool, op.assignment.ladder].filter((form) => form !== undefined);
      if (forms.length !== 1) throw new Error(tr("profile / pool / ladder のどれか1つだけを指定してください。", "Specify exactly one of profile / pool / ladder."));
      if (op.kind === "internal_agents" && op.assignment.pool !== undefined) throw new Error(tr("internal_agents には pool を使えません。", "internal_agents cannot use a pool."));
      document.setIn(["provider", "targets", op.kind, op.name], document.createNode(op.assignment));
      break;
    }
    case "deleteTarget":
      document.deleteIn(["provider", "targets", op.kind, op.name]);
      pruneEmpty(document, ["provider", "targets", op.kind]);
      pruneEmpty(document, ["provider", "targets"]);
      break;
    case "setAutoRouting":
      if (op.strategy !== undefined) {
        if (op.strategy === null) document.deleteIn(["provider", "auto_routing", "strategy"]);
        else document.setIn(["provider", "auto_routing", "strategy"], op.strategy);
      }
      if (op.routerProfile !== undefined) {
        if (op.routerProfile === null) document.deleteIn(["provider", "auto_routing", "router_profile"]);
        else document.setIn(["provider", "auto_routing", "router_profile"], op.routerProfile);
      }
      pruneEmpty(document, ["provider", "auto_routing"]);
      break;
    case "setPool": {
      if (op.candidates.length === 0) throw new Error(tr("プールには候補が1つ以上必要です。", "A pool needs at least one candidate."));
      const pool: Record<string, unknown> = {
        candidates: op.candidates.map((candidate) => (candidate.tier ? { profile: candidate.profile, tier: candidate.tier } : { profile: candidate.profile })),
      };
      if (op.fallbackProfile) pool.fallback_profile = op.fallbackProfile;
      document.setIn(["provider", "auto_routing", "pools", op.name], document.createNode(pool));
      break;
    }
    case "deletePool":
      document.deleteIn(["provider", "auto_routing", "pools", op.name]);
      pruneEmpty(document, ["provider", "auto_routing", "pools"]);
      pruneEmpty(document, ["provider", "auto_routing"]);
      break;
  }
}

export async function applyRuntimeOps(cwd: string, scope: RuntimeScope, ops: RuntimeOp[]) {
  const path = runtimePath(cwd, scope);
  const source = existsSync(path) ? readFileSync(path, "utf8") : "";
  const document = parseDocument(source.trim() === "" ? "version: 1\n" : source);
  if (document.errors.length > 0) {
    return { ok: false, error: `YAML: ${document.errors[0]?.message ?? "parse error"}`, path, backup: null, file: null };
  }
  if (!document.has("version")) document.set("version", 1);
  const borrowed = otherScopeNames(cwd, scope);
  const before = new Set(danglingRefs((document.toJS() as Plain).provider, borrowed));
  try {
    for (const op of ops) applyOp(document, op);
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error), path, backup: null, file: null };
  }
  // Only what this edit broke counts; a reference that was already dangling stays the user's to fix.
  const introduced = danglingRefs((document.toJS() as Plain).provider, borrowed).filter((issue) => !before.has(issue));
  if (introduced.length > 0) {
    return { ok: false, error: introduced.slice(0, 6).join("\n"), path, backup: null, file: null };
  }
  return saveRuntime(cwd, scope, document.toString());
}

// ---------------------------------------------------------------------------
// Pi models (`pi --list-models`)

export function listPiModels(): Promise<{ models: PiModel[]; error: string | null }> {
  return new Promise((resolve) => {
    execFile("pi", ["--list-models"], { encoding: "utf8", timeout: 60_000, maxBuffer: 8 * 1024 * 1024 }, (error, stdout) => {
      if (error && !stdout) {
        resolve({ models: [], error: `pi --list-models: ${error.message}` });
        return;
      }
      const models: PiModel[] = [];
      for (const line of stdout.split("\n")) {
        const columns = line.trim().split(/\s+/);
        if (columns.length < 6 || line.startsWith("[") || columns[0] === "provider") continue;
        const [provider, id, context, , thinking, images] = columns;
        if (!provider || !id) continue;
        models.push({ provider, id, context: context ?? "", thinking: thinking === "yes", images: images === "yes" });
      }
      resolve({ models, error: null });
    });
  });
}

// ---------------------------------------------------------------------------
// Pi packages: search and recommendations

interface NpmSearchObject {
  package: {
    name: string;
    version?: string;
    description?: string;
    links?: { npm?: string; homepage?: string; repository?: string };
  };
  downloads?: { weekly?: number; monthly?: number };
  score?: { final?: number };
}

async function npmSearch(text: string, size: number): Promise<NpmSearchObject[]> {
  const url = new URL("https://registry.npmjs.org/-/v1/search");
  url.searchParams.set("text", text);
  url.searchParams.set("size", String(size));
  const response = await fetch(url, { signal: AbortSignal.timeout(15_000), headers: { accept: "application/json" } });
  if (!response.ok) throw new Error(`npm search ${response.status}`);
  const body = (await response.json()) as { objects?: NpmSearchObject[] };
  return body.objects ?? [];
}

function toPackage(object: NpmSearchObject, source: PiPackage["source"], reason: string): PiPackage {
  const { name, version, description, links } = object.package;
  return {
    spec: `npm:${name}`,
    name,
    description: description ?? "",
    version: version ?? null,
    url: links?.npm ?? links?.homepage ?? null,
    weeklyDownloads: object.downloads?.weekly ?? null,
    reason,
    source,
  };
}

export async function searchPiPackages(query: string): Promise<{ packages: PiPackage[]; error: string | null }> {
  try {
    const objects = await npmSearch(`keywords:pi-package ${query}`.trim(), 25);
    return { packages: objects.map((object) => toPackage(object, "search", tr("検索", "Search"))), error: null };
  } catch (error) {
    return { packages: [], error: error instanceof Error ? error.message : String(error) };
  }
}

/** Packages in the user's Pi settings (~/.pi/agent/settings.json). */
function installedPiPackages(): string[] {
  try {
    const settings = JSON.parse(readFileSync(join(homedir(), ".pi", "agent", "settings.json"), "utf8")) as { packages?: unknown[] };
    return (settings.packages ?? [])
      .map((entry) => (typeof entry === "string" ? entry : typeof entry === "object" && entry !== null ? String((entry as { source?: unknown }).source ?? "") : ""))
      .filter((source) => source.startsWith("npm:") || source.startsWith("git:"));
  } catch {
    return [];
  }
}

/**
 * Generic technology terms for this checkout. Only these words leave the
 * machine (as npm search terms); project names and paths never do.
 */
const DEPENDENCY_TERMS: Array<[RegExp, string]> = [
  [/^react(-dom)?$/, "react"],
  [/^next$/, "nextjs"],
  [/^vue$/, "vue"],
  [/^svelte$/, "svelte"],
  [/^typescript$/, "typescript"],
  [/^(vitest|jest|mocha)$/, "testing"],
  [/^(playwright|@playwright\/test|puppeteer)$/, "browser"],
  [/^tailwindcss$/, "tailwind"],
  [/^(express|hono|fastify|koa)$/, "api"],
  [/^(prisma|drizzle-orm|typeorm)$/, "database"],
  [/^@roblox-ts\//, "roblox"],
  [/^roblox-ts$/, "roblox"],
];

const FILE_TERMS: Array<[string, string]> = [
  ["Cargo.toml", "rust"],
  ["pyproject.toml", "python"],
  ["requirements.txt", "python"],
  ["go.mod", "go"],
  ["Gemfile", "ruby"],
  ["pom.xml", "java"],
  ["build.gradle", "java"],
  ["wally.toml", "roblox"],
  ["rokit.toml", "roblox"],
  ["aftman.toml", "roblox"],
  ["default.project.json", "roblox"],
  ["ProjectSettings", "unity"],
  ["Dockerfile", "docker"],
];

export function projectTerms(cwd: string): string[] {
  const terms = new Set<string>();
  try {
    const pkg = JSON.parse(readFileSync(join(cwd, "package.json"), "utf8")) as Record<string, Record<string, string> | undefined>;
    const names = [...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.devDependencies ?? {})];
    for (const name of names) {
      for (const [pattern, term] of DEPENDENCY_TERMS) if (pattern.test(name)) terms.add(term);
    }
  } catch {
    // No package.json.
  }
  let entries: string[] = [];
  try {
    entries = readdirSync(cwd);
  } catch {
    entries = [];
  }
  for (const [file, term] of FILE_TERMS) if (entries.includes(file)) terms.add(term);
  if (entries.some((entry) => entry.endsWith(".luau") || entry.endsWith(".lua"))) terms.add("roblox");
  if (existsSync(join(cwd, ".git"))) terms.add("git");
  return [...terms].slice(0, 4);
}

export async function recommendPiPackages(cwd: string, current: string[]) {
  const have = new Set(current.map((spec) => spec.replace(/@[^/@]*$/, "")));
  const seen = new Set<string>();
  const result: PiPackage[] = [];
  const add = (item: PiPackage) => {
    const key = item.spec.replace(/@[^/@]*$/, "");
    if (have.has(key) || seen.has(key)) return;
    seen.add(key);
    result.push(item);
  };

  // 1. What the user already runs in Pi: TAKT does not read Pi's settings, so a
  //    profile only gets these when they are listed in its extensions.
  for (const spec of installedPiPackages()) {
    add({ spec, name: spec.replace(/^(npm|git):/, ""), description: "", version: null, url: null, weeklyDownloads: null, reason: tr("普段の Pi で使っている拡張機能", "Extensions you already use in Pi"), source: "mine" });
  }

  const terms = projectTerms(cwd);
  let error: string | null = null;
  try {
    // 2. Matches for this project's stack, then 3. what is popular overall.
    const byTerm = await Promise.all(terms.map(async (term) => [term, await npmSearch(`keywords:pi-package ${term}`, 6)] as const));
    for (const [term, objects] of byTerm) {
      // npm text search is fuzzy; keep packages that actually mention the term.
      const relevant = objects.filter((object) => `${object.package.name} ${object.package.description ?? ""}`.toLowerCase().includes(term));
      for (const object of relevant) add(toPackage(object, "project", tr(`このプロジェクト（${term}）向け`, `For this project (${term})`)));
    }
    const popular = await npmSearch("keywords:pi-package", 30);
    popular.sort((left, right) => (right.downloads?.weekly ?? 0) - (left.downloads?.weekly ?? 0));
    for (const object of popular.slice(0, 15)) add(toPackage(object, "popular", tr("人気", "Popular")));
  } catch (cause) {
    error = cause instanceof Error ? cause.message : String(cause);
  }
  return { packages: result.slice(0, 40), terms, error };
}
