// TAKT's CHANGELOG.md / docs/CHANGELOG.ja.md: parse the entries between two
// versions and mark what looks like it touches the user's setup.
//
// Format ("Keep a Changelog"): `## [0.78.0] - 2026-11-30`, `### Added`, and
// bullet entries. Breaking entries start with `**BREAKING:**` (older ones
// with `BREAKING:`).
import type { Changelog } from "./contract.js";
import { tr } from "../../lib/lang.js";

export function parseVersion(version: string): [number, number, number, string] | null {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-(.+))?$/.exec(version.trim());
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3]), match[4] ?? ""];
}

/** Negative when a < b. A pre-release sorts before its release. */
export function compareVersions(a: string, b: string): number {
  const left = parseVersion(a);
  const right = parseVersion(b);
  if (!left || !right) return a.localeCompare(b);
  for (let index = 0; index < 3; index += 1) {
    const diff = (left[index] as number) - (right[index] as number);
    if (diff !== 0) return diff;
  }
  if (left[3] === right[3]) return 0;
  if (left[3] === "") return 1;
  if (right[3] === "") return -1;
  return left[3].localeCompare(right[3]);
}

/** What the changelog is compared with: the user's providers and config keys. */
export interface UserSetup {
  /** provider name → profile names that use it */
  providers: Map<string, string[]>;
  /** config.yaml / runtime.yaml top-level keys in use */
  keys: Set<string>;
}

const PROVIDER_PATTERNS: Record<string, RegExp> = {
  "claude-sdk": /claude[- ]?(?:agent[- ]?)?sdk|claude-sdk/i,
  "claude-headless": /claude-headless/i,
  "claude-terminal": /claude-terminal/i,
  claude: /claude/i,
  codex: /codex/i,
  opencode: /opencode/i,
  pi: /(?<![\w-])pi(?![\w-])/i,
  "deepseek-harness": /deepseek/i,
  cursor: /(?<![\w-])cursor(?![\w-])/i,
  copilot: /copilot/i,
  kiro: /kiro/i,
  devin: /devin/i,
};

export function affectsOf(text: string, setup: UserSetup): string[] {
  const affects: string[] = [];
  for (const [provider, profiles] of setup.providers) {
    const pattern = PROVIDER_PATTERNS[provider] ?? new RegExp(`(?<![\\w-])${provider.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w-])`, "i");
    if (pattern.test(text)) affects.push(tr(`${provider}（プロファイル: ${profiles.join(", ") || "-"}）`, `${provider} (profiles: ${profiles.join(", ") || "-"})`));
  }
  for (const key of setup.keys) {
    // Keys with an underscore or a dot are specific enough to match as text.
    if (/[_.]/.test(key) && text.includes(key)) affects.push(tr(`設定: ${key}`, `Setting: ${key}`));
  }
  return affects;
}

function plain(text: string): string {
  return text
    .replace(/\[([^\]]+)\]\((?:[^)]+)\)/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

const IGNORED_HEADINGS = /^(internal|内部|internal changes)$/i;

export function parseChangelog(markdown: string, from: string, to: string, setup: UserSetup): Changelog["versions"] {
  const versions: Changelog["versions"] = [];
  let current: Changelog["versions"][number] | null = null;
  let section: Changelog["versions"][number]["sections"][number] | null = null;
  let entry: string[] | null = null;

  const flush = () => {
    if (entry && section) {
      const raw = entry.join(" ");
      const breaking = /^(?:\*\*)?BREAKING:?(?:\*\*)?:?/i.test(raw);
      const text = plain(raw.replace(/^(?:\*\*)?BREAKING:?(?:\*\*)?:?\s*/i, ""));
      section.entries.push({ text, breaking, affects: breaking ? affectsOf(text, setup) : [] });
    }
    entry = null;
  };

  for (const line of markdown.split("\n")) {
    const heading = /^## \[([^\]]+)\](?:\s*-\s*(.+))?\s*$/.exec(line);
    if (heading) {
      flush();
      const version = heading[1] as string;
      const wanted = parseVersion(version) !== null && compareVersions(version, from) > 0 && compareVersions(version, to) <= 0;
      current = wanted ? { version, date: heading[2]?.trim() ?? null, sections: [] } : null;
      section = null;
      if (current) versions.push(current);
      continue;
    }
    if (!current) continue;
    const sub = /^### (.+?)\s*$/.exec(line);
    if (sub) {
      flush();
      const name = sub[1] as string;
      section = IGNORED_HEADINGS.test(name) ? null : { heading: name, entries: [] };
      if (section) current.sections.push(section);
      continue;
    }
    if (!section) continue;
    if (/^- /.test(line)) {
      flush();
      entry = [line.slice(2).trim()];
    } else if (entry && /^\s+\S/.test(line)) {
      entry.push(line.trim());
    } else if (line.trim() === "") {
      flush();
    }
  }
  flush();
  return versions.filter((version) => version.sections.some((candidate) => candidate.entries.length > 0));
}
