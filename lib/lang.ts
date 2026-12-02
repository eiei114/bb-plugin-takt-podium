// The plugin's display language: Japanese or English. Shared by the page, the
// server and the host (no Node or DOM imports here). The page decides it — the
// viewer's choice, else the system language — and tells the server, which
// tells each host; the server and the host then make their messages in it.
//
// Every user-facing string is written as a pair at its call site:
// tr("受信箱", "Inbox").
export const LANGS = ["ja", "en"] as const;
export type Lang = (typeof LANGS)[number];
export type LangSetting = "auto" | Lang;

/** Japanese for a Japanese locale ("ja", "ja-JP", "ja_JP.UTF-8"), English for any other. */
export function langOf(locale: string | null | undefined): Lang {
  return locale && /^ja(?:[-_.]|$)/i.test(locale.trim()) ? "ja" : "en";
}

function initialLocale(): string | undefined {
  if (typeof navigator !== "undefined" && typeof navigator.language === "string" && navigator.language) return navigator.language;
  const env = typeof process !== "undefined" ? process.env : undefined;
  const fromEnv = env?.LC_ALL || env?.LC_MESSAGES || env?.LANG;
  if (fromEnv) return fromEnv;
  try {
    return Intl.DateTimeFormat().resolvedOptions().locale;
  } catch {
    return undefined;
  }
}

let current: Lang = langOf(initialLocale());

export function lang(): Lang {
  return current;
}

export function setLang(next: Lang): void {
  current = next;
}

export function isLang(value: unknown): value is Lang {
  return value === "ja" || value === "en";
}

/** The text in the current language. */
export function tr(ja: string, en: string): string {
  return current === "ja" ? ja : en;
}

/** For dates and numbers: the locale tag of the current language. */
export function localeTag(): string {
  return current === "ja" ? "ja-JP" : "en-US";
}
