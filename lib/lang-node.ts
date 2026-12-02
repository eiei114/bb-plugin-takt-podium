// The display language on the project's machine (host worker, detached jobs,
// chat agents): kept in <BB_PLUGIN_TAKT_HOME or ~/.bb-plugin-takt>/lang.json so
// processes that start later use what the page last chose.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { isLang, setLang, type Lang } from "./lang.js";

function langFile(): string {
  return join(process.env.BB_PLUGIN_TAKT_HOME || join(homedir(), ".bb-plugin-takt"), "lang.json");
}

/** Use the saved language, if any (else the process's locale stays). */
export function loadSavedLang(): void {
  try {
    const saved = JSON.parse(readFileSync(langFile(), "utf8")) as { lang?: unknown };
    if (isLang(saved.lang)) setLang(saved.lang);
  } catch {
    // Not saved yet: keep the locale's.
  }
}

export function saveLang(next: Lang): void {
  setLang(next);
  try {
    const file = langFile();
    mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(file, `${JSON.stringify({ lang: next })}\n`);
  } catch {
    // Best effort: this process still uses it.
  }
}
