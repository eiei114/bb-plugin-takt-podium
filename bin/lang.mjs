// The display language of the chat agents: the plugin page's choice, saved by
// the host in <BB_PLUGIN_TAKT_HOME or ~/.bb-plugin-takt>/lang.json
// ({"lang":"ja"|"en"}); else the locale. Re-read every few seconds so a change
// on the page applies without restarting the agent. Never writes to stdout.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const RECHECK_MS = 3000;
let cached = null;
let checkedAt = 0;

function readSaved() {
  try {
    const file = join(process.env.BB_PLUGIN_TAKT_HOME || join(homedir(), ".bb-plugin-takt"), "lang.json");
    const lang = JSON.parse(readFileSync(file, "utf8"))?.lang;
    return lang === "ja" || lang === "en" ? lang : null;
  } catch {
    return null;
  }
}

/** "ja" / "en" from LC_ALL, LC_MESSAGES, LANG; null when none is set. */
function localeLang() {
  const value = process.env.LC_ALL || process.env.LC_MESSAGES || process.env.LANG;
  if (!value) return null;
  return value.toLowerCase().startsWith("ja") ? "ja" : "en";
}

/** The language to show now: saved choice, else locale, else `fallback` (default "en"). */
export function currentLang(fallback = "en") {
  const now = Date.now();
  if (now - checkedAt > RECHECK_MS) {
    cached = readSaved();
    checkedAt = now;
  }
  return cached ?? localeLang() ?? fallback;
}

/** tr(ja, en): the string in the current language. */
export function tr(ja, en) {
  return currentLang() === "ja" ? ja : en;
}
