// 表示言語 / display language on the page: the viewer's choice (自動 / 日本語 /
// English, kept per viewer), where 自動 follows the system language (Japanese
// when it is Japanese, English otherwise). Components call tr("…", "…") from
// lib/lang; the page re-renders everything under a key of the language when it
// changes, and tells the server (set_lang) so its messages follow.
import { useSyncExternalStore } from "react";
import { cn } from "@/lib/utils";
import { langOf, setLang, tr, type Lang, type LangSetting } from "./lang";

export { tr } from "./lang";

const SETTING_KEY = "bb-plugin-takt.lang";
const listeners = new Set<() => void>();

function readSetting(): LangSetting {
  try {
    const saved = window.localStorage.getItem(SETTING_KEY);
    return saved === "ja" || saved === "en" ? saved : "auto";
  } catch {
    return "auto";
  }
}

/** The system's language: what 自動 resolves to. */
export function systemLang(): Lang {
  return langOf(typeof navigator !== "undefined" ? navigator.language : undefined);
}

function resolve(choice: LangSetting): Lang {
  return choice === "auto" ? systemLang() : choice;
}

let setting: LangSetting = readSetting();
setLang(resolve(setting));
let snapshot = `${setting}:${resolve(setting)}`;

export function chooseLang(next: LangSetting): void {
  setting = next;
  try {
    if (next === "auto") window.localStorage.removeItem(SETTING_KEY);
    else window.localStorage.setItem(SETTING_KEY, next);
  } catch {
    // Not kept: this window still switches.
  }
  setLang(resolve(next));
  snapshot = `${setting}:${resolve(setting)}`;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  // Another window of bb chose a language: follow it.
  const onStorage = (event: StorageEvent) => {
    if (event.key === SETTING_KEY) chooseLang(readSetting());
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

/** The current language and the viewer's choice; re-renders when either changes. */
export function useLang(): { lang: Lang; setting: LangSetting } {
  const value = useSyncExternalStore(subscribe, () => snapshot, () => snapshot);
  const [choice, current] = value.split(":") as [LangSetting, Lang];
  return { lang: current, setting: choice };
}

/** 自動 / 日本語 / English, compact (for the page's top bar). */
export function LangSwitch({ className }: { className?: string }) {
  const { setting: choice } = useLang();
  const options: Array<[LangSetting, string]> = [
    ["auto", tr("自動", "Auto")],
    ["ja", "日本語"],
    ["en", "English"],
  ];
  return (
    <div role="radiogroup" aria-label={tr("表示言語", "Display language")} className={cn("flex items-center rounded-full border border-border p-px text-[10px] leading-4", className)}>
      {options.map(([value, label]) => (
        <button
          key={value}
          type="button"
          role="radio"
          aria-checked={choice === value}
          onClick={() => chooseLang(value)}
          title={value === "auto" ? tr(`システムの言語に合わせる（いまは${systemLang() === "ja" ? "日本語" : "English"}）`, `Follow the system language (now ${systemLang() === "ja" ? "日本語" : "English"})`) : undefined}
          className={cn("rounded-full px-1.5 py-px", choice === value ? "bg-muted font-medium text-foreground" : "text-muted-foreground hover:text-foreground")}
        >
          {label}
        </button>
      ))}
    </div>
  );
}
