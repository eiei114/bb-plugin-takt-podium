// Host side of the config.yaml form: read, set keys, raw save. Every write is
// checked with TAKT's own schema (GlobalConfigSchema / ProjectConfigSchema)
// first and keeps the previous file as config.yaml.bak.<timestamp>.
//
// Edits go through a YAML document, so comments and the keys the form does not
// know stay as they are.
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { isMap, parse as parseYaml, parseDocument } from "yaml";
import { findTaktRoot } from "../../lib/host-lib.js";
import type { ConfigFile, RuntimeScope, TargetSuggestions } from "./contract.js";
import { runtimePath } from "./runtime-host.js";
import { validateAgainstTakt } from "./validate.js";
import { tr } from "../../lib/lang.js";

export function configPath(cwd: string, scope: RuntimeScope): string {
  return scope === "global" ? join(homedir(), ".takt", "config.yaml") : join(cwd, ".takt", "config.yaml");
}

/** Provider settings that must not coexist with an active runtime.yaml provider section (TAKT stops with "Mixed provider configuration"). */
const LEGACY_PROVIDER_KEYS = ["provider", "model", "provider_options", "provider_routing", "persona_providers", "auto_routing", "takt_providers"];

function plain(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function runtimeIsActive(cwd: string): boolean {
  for (const scope of ["global", "project"] as const) {
    try {
      const provider = plain(plain(parseYaml(readFileSync(runtimePath(cwd, scope), "utf8"))).provider);
      if (provider.defaults !== undefined) return true;
    } catch {
      // Missing or unreadable: not active.
    }
  }
  return false;
}

function legacyKeysIn(value: unknown): string[] {
  const record = plain(value);
  return LEGACY_PROVIDER_KEYS.filter((key) => record[key] !== undefined);
}

function timestamp(): string {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
}

export async function validateConfigText(cwd: string, scope: RuntimeScope, text: string): Promise<ConfigFile["validation"]> {
  let raw: unknown;
  try {
    raw = parseYaml(text);
  } catch (error) {
    return { ok: false, error: `YAML: ${error instanceof Error ? error.message : String(error)}`, warning: null };
  }
  if (raw === null || raw === undefined) return { ok: true, error: null, warning: null };
  if (typeof raw !== "object" || Array.isArray(raw)) return { ok: false, error: tr("config.yaml は YAML のオブジェクト（キーと値）である必要があります。", "config.yaml must be a YAML object (keys and values)."), warning: null };
  const checked = await validateAgainstTakt(scope === "global" ? "global" : "project", raw);
  if (checked.loaded && !checked.ok) return { ok: false, error: checked.error, warning: null };
  const warnings: string[] = [];
  if (!checked.loaded) warnings.push(tr("TAKT の検証機能を読み込めなかったため、YAML の書式だけを確認しました。", "Could not load TAKT's validation, so only the YAML syntax was checked."));
  const legacy = legacyKeysIn(raw);
  if (legacy.length > 0 && runtimeIsActive(cwd)) {
    warnings.push(tr(`runtime.yaml にプロバイダの設定があるため、${legacy.join(", ")} は使えません（TAKT が「Mixed provider configuration」で停止します）。runtime.yaml 側に移してください。`, `runtime.yaml already sets providers, so ${legacy.join(", ")} cannot be used (TAKT stops with "Mixed provider configuration"). Move them to runtime.yaml.`));
  }
  return { ok: true, error: null, warning: warnings.length > 0 ? warnings.join("\n") : null };
}

export async function readConfig(cwd: string, scope: RuntimeScope): Promise<ConfigFile> {
  const path = configPath(cwd, scope);
  const exists = existsSync(path);
  const text = exists ? readFileSync(path, "utf8") : "";
  let data: unknown = null;
  try {
    data = text === "" ? null : parseYaml(text);
  } catch {
    data = null;
  }
  return { path, exists, text, data, validation: await validateConfigText(cwd, scope, text) };
}

export async function saveConfig(cwd: string, scope: RuntimeScope, text: string) {
  const path = configPath(cwd, scope);
  const validation = await validateConfigText(cwd, scope, text);
  if (!validation.ok) return { ok: false, error: validation.error, path, backup: null, file: null };
  // A legacy provider key is a warning on read, but writing a new one next to an active runtime.yaml is refused.
  let previous: unknown = null;
  try {
    previous = existsSync(path) ? parseYaml(readFileSync(path, "utf8")) : null;
  } catch {
    previous = null;
  }
  let next: unknown = null;
  try {
    next = parseYaml(text);
  } catch {
    next = null;
  }
  const added = legacyKeysIn(next).filter((key) => !legacyKeysIn(previous).includes(key));
  if (added.length > 0 && runtimeIsActive(cwd)) {
    return {
      ok: false,
      error: tr(`runtime.yaml にプロバイダの設定があるため、${added.join(", ")} は config.yaml に書けません。runtime.yaml 側で設定してください。`, `runtime.yaml already sets providers, so ${added.join(", ")} cannot be written to config.yaml. Set them in runtime.yaml.`),
      path,
      backup: null,
      file: null,
    };
  }
  mkdirSync(dirname(path), { recursive: true });
  let backup: string | null = null;
  if (existsSync(path)) {
    backup = `${path}.bak.${timestamp()}`;
    copyFileSync(path, backup);
  }
  writeFileSync(path, text.endsWith("\n") ? text : `${text}\n`);
  return { ok: true, error: null, path, backup, file: await readConfig(cwd, scope) };
}

export async function applyConfig(cwd: string, scope: RuntimeScope, set: Record<string, string | number | boolean | string[] | null>) {
  const path = configPath(cwd, scope);
  const source = existsSync(path) ? readFileSync(path, "utf8") : "";
  const document = parseDocument(source);
  if (document.errors.length > 0) {
    return { ok: false, error: `YAML: ${document.errors[0]?.message ?? "parse error"}`, path, backup: null, file: null };
  }
  if (document.contents === null || !isMap(document.contents)) {
    if (document.contents !== null) return { ok: false, error: tr("config.yaml は YAML のオブジェクトではありません。", "config.yaml is not a YAML object."), path, backup: null, file: null };
    document.contents = document.createNode({}) as unknown as typeof document.contents;
  }
  for (const [key, value] of Object.entries(set)) {
    const keyPath = key.split(".");
    if (value === null) {
      document.deleteIn(keyPath);
      // Drop a parent map the removal emptied (notification_sound_events: {}).
      for (let depth = keyPath.length - 1; depth > 0; depth -= 1) {
        const parent = document.getIn(keyPath.slice(0, depth), true);
        if (isMap(parent) && parent.items.length === 0) document.deleteIn(keyPath.slice(0, depth));
        else break;
      }
    } else {
      document.setIn(keyPath, value);
    }
  }
  return saveConfig(cwd, scope, document.toString());
}

// ---------------------------------------------------------------------------
// Names for assignment suggestions: personas, tags and steps the workflows use

function walk(node: unknown, visit: (key: string, value: unknown) => void): void {
  if (Array.isArray(node)) {
    for (const item of node) walk(item, visit);
  } else if (node && typeof node === "object") {
    for (const [key, value] of Object.entries(node)) {
      visit(key, value);
      walk(value, visit);
    }
  }
}

function yamlFiles(dir: string): string[] {
  try {
    return readdirSync(dir).filter((name) => name.endsWith(".yaml") || name.endsWith(".yml")).map((name) => join(dir, name));
  } catch {
    return [];
  }
}

function languageOf(cwd: string): string {
  for (const file of [join(cwd, ".takt", "config.yaml"), join(homedir(), ".takt", "config.yaml")]) {
    try {
      const language = plain(parseYaml(readFileSync(file, "utf8"))).language;
      if (language === "ja" || language === "en") return language;
    } catch {
      // Try the next file.
    }
  }
  return "en";
}

export function targetSuggestions(cwd: string): TargetSuggestions {
  const personas = new Set<string>();
  const tags = new Set<string>();
  const steps = new Set<string>();
  const taktRoot = findTaktRoot();
  const language = languageOf(cwd);
  const workflowDirs = [
    ...(taktRoot ? [join(taktRoot, "builtins", language, "workflows")] : []),
    join(homedir(), ".takt", "workflows"),
    join(cwd, ".takt", "workflows"),
  ];
  const stepDirs = [
    ...(taktRoot ? [join(taktRoot, "builtins", language, "steps")] : []),
    join(homedir(), ".takt", "steps"),
    join(cwd, ".takt", "steps"),
  ];
  let error: string | null = null;
  for (const dir of [...workflowDirs, ...stepDirs]) {
    for (const file of yamlFiles(dir)) {
      let doc: unknown;
      try {
        doc = parseYaml(readFileSync(file, "utf8"));
      } catch {
        continue;
      }
      walk(doc, (key, value) => {
        if (key === "persona" && typeof value === "string" && value !== "") personas.add(value);
        if (key === "tags" && Array.isArray(value)) for (const tag of value) if (typeof tag === "string") tags.add(tag);
      });
      // Step targets are named <leaf-workflow>/<step>; only files in workflows/ are workflows.
      const record = plain(doc);
      if (workflowDirs.includes(dir) && Array.isArray(record.steps)) {
        const workflow = typeof record.name === "string" ? record.name : (file.split("/").at(-1) ?? "").replace(/\.ya?ml$/, "");
        const visitSteps = (list: unknown[]) => {
          for (const step of list) {
            const entry = plain(step);
            if (typeof entry.name === "string") steps.add(`${workflow}/${entry.name}`);
            if (Array.isArray(entry.parallel)) visitSteps(entry.parallel);
          }
        };
        visitSteps(record.steps);
      }
    }
  }
  if (!taktRoot) error = tr("takt が見つからないため、同梱の workflow を読み込めませんでした。", "takt was not found, so the bundled workflows could not be loaded.");
  const sorted = (set: Set<string>) => [...set].sort((a, b) => a.localeCompare(b)).slice(0, 600);
  return { personas: sorted(personas), tags: sorted(tags), steps: sorted(steps), internalAgents: ["selector", "assistant", "loop-judge", "review-completion-judge"], error };
}
