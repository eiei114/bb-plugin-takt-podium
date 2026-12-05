// Shared UI pieces and data helpers for the TAKT page.
/* eslint-disable @typescript-eslint/no-unused-vars */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { Markdown, useBbNavigate, useRealtime, useRpc } from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { tr } from "./i18n";
import type { rpcContract } from "../server";
import type { TaktTool } from "../contract";

export type Rpc = ReturnType<typeof useRpc<typeof rpcContract>>;
export type Json = Record<string, unknown>;

export const TAKT_CHANGED = "takt-changed";
/** Published by the server when TAKT state changed (lib/server-api.ts): the badges ask again. */
export const BADGES_CHANGED = "takt-badges";
/** The same, inside this window: a page that just changed something (the inbox page deciding an item). */
export const BADGES_LOCAL_EVENT = "bb-plugin-takt:badges";
export const PROJECT_KEY = "bb-plugin-takt.projectId";

export function refreshBadges(): void {
  window.dispatchEvent(new Event(BADGES_LOCAL_EVENT));
}

const FOCUS_REFRESH_GAP_MS = 3_000;

/**
 * Keeps a badge current: `refresh` runs now, every `pollMs` while the window is
 * visible, when the server reports a change (an answer, a decision, a task that
 * finished), when this window changes something, and when the window comes back
 * into view. One call at a time; whatever asks meanwhile runs once more after it.
 */
export function useBadgeRefresh(refresh: () => Promise<unknown>, pollMs: number): void {
  const latest = useRef(refresh);
  latest.current = refresh;
  const state = useRef({ running: false, again: false, last: 0, alive: true });
  const run = useCallback(() => {
    const current = state.current;
    if (!current.alive) return;
    if (current.running) {
      current.again = true;
      return;
    }
    current.running = true;
    current.last = Date.now();
    void latest
      .current()
      .catch(() => undefined)
      .finally(() => {
        current.running = false;
        if (current.again) {
          current.again = false;
          run();
        }
      });
  }, []);
  useEffect(() => {
    state.current.alive = true;
    run();
    const timer = setInterval(() => {
      if (document.visibilityState !== "hidden") run();
    }, pollMs);
    const onVisible = () => {
      if (document.visibilityState !== "hidden" && Date.now() - state.current.last > FOCUS_REFRESH_GAP_MS) run();
    };
    window.addEventListener("focus", onVisible);
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener(BADGES_LOCAL_EVENT, run);
    return () => {
      state.current.alive = false;
      clearInterval(timer);
      window.removeEventListener("focus", onVisible);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener(BADGES_LOCAL_EVENT, run);
    };
  }, [run, pollMs]);
  useRealtime(BADGES_CHANGED, run);
}

// ---------------------------------------------------------------------------
// Data helpers

export function errorText(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

export async function callTakt<T = Json>(rpc: Rpc, projectId: string, tool: TaktTool, args: Json = {}): Promise<T> {
  const result = await rpc.call("takt_call", { projectId, tool, args });
  if (!result.ok) throw new Error(result.text || `${tool} failed`);
  try {
    return JSON.parse(result.text) as T;
  } catch {
    return { text: result.text } as T;
  }
}

/** Read every page of a takt-mcp collection (offset/limit pagination). */
export async function callAllPages<T>(rpc: Rpc, projectId: string, tool: TaktTool, key: string, args: Json = {}): Promise<T[]> {
  const items: T[] = [];
  let offset = 0;
  for (let page = 0; page < 10; page += 1) {
    const response = await callTakt<Json>(rpc, projectId, tool, { ...args, limit: 50, offset });
    const batch = (response[key] as T[] | undefined) ?? [];
    items.push(...batch);
    const next = response.nextOffset;
    if (typeof next !== "number" || batch.length === 0) break;
    offset = next;
  }
  return items;
}

/**
 * Read a long text view in 4 KiB slices. A report reads forward from the start;
 * a log reads backward from its end, so its slices are prepended.
 */
export async function readText(rpc: Rpc, projectId: string, args: Json, maxSlices = 64): Promise<string> {
  const key = args.view === "log" ? "log" : "report";
  let text = "";
  let offset = 0;
  for (let slice = 0; slice < maxSlices; slice += 1) {
    const response = await callTakt<Json>(rpc, projectId, "takt_get_run", { ...args, offset, maxBytes: 4096 });
    const part = response[key] as Json | undefined;
    const chunk = str(part?.content);
    const backward = part?.direction === "backward";
    text = backward ? chunk + text : text + chunk;
    const next = part?.nextOffset;
    if (part?.truncated !== true || typeof next !== "number" || chunk === "") return text;
    offset = next;
  }
  return key === "log" ? `${tr("…（古い部分は省略）", "… (older part omitted)")}\n${text}` : `${text}\n${tr("…（以降は省略）", "… (rest omitted)")}`;
}

export function formatTime(iso: unknown): string {
  if (typeof iso !== "string") return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString(undefined, { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
}

export function str(value: unknown): string {
  return typeof value === "string" ? value : value === undefined || value === null ? "" : String(value);
}

export function firstLine(value: unknown): string {
  return str(value).replace(/^#+\s*/gm, "").split("\n").map((line) => line.trim()).find((line) => line !== "" && line !== "Goal") ?? "";
}

// ---------------------------------------------------------------------------
// Small UI pieces

/**
 * For a page's scroll container (and anything portaled out of it). On a phone:
 * no sideways panning, so a row a few pixels too wide cannot make the page slide
 * while it scrolls; and form fields at 16 px, so iOS does not zoom the page in
 * when one is focused.
 */
export const MOBILE_PAGE_CLASS = "overflow-x-hidden overscroll-x-none overscroll-y-contain pointer-coarse:[&_:is(input,select,textarea)]:text-base";

/** A row that scrolls sideways when it does not fit (tab strips on a phone), without a scrollbar. */
export const SIDEWAYS_SCROLL_CLASS = "overflow-x-auto overscroll-x-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden";

/**
 * Flexible text in a wrapping row: it keeps at least this width (or the row's),
 * so the buttons beside it move to the next line instead of squeezing it into
 * one character per line.
 */
export const WRAP_TEXT_CLASS = "min-w-[min(100%,14rem)] flex-1";

/**
 * On a phone a list's detail sits under the list (one column): bring it into
 * view after a pick, or the tap seems to do nothing.
 */
export function revealOnPhone(element: HTMLElement | null): void {
  if (!element || !window.matchMedia("(max-width: 767px)").matches) return;
  window.requestAnimationFrame(() => element.scrollIntoView({ behavior: "smooth", block: "start" }));
}

export function EmptyState({ children }: { children: ReactNode }) {
  return (
    <div role="status" className="rounded-lg border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground">
      {children}
    </div>
  );
}

/** How long a load may take before it says so: a quick one never flashes 「読み込み中…」. */
const LOADING_DELAY_MS = 400;

/** False for the first `ms` after mounting, then true. */
export function useDelayed(ms = LOADING_DELAY_MS): boolean {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setShown(true), ms);
    return () => clearTimeout(timer);
  }, [ms]);
  return shown;
}

/**
 * 「読み込み中…」 that keeps its place but stays invisible for a moment, so a
 * quick load goes from nothing to the content instead of flashing the notice.
 * `inline`: a line of small text instead of the dashed box.
 */
export function LoadingState({ children, inline = false, className }: { children?: ReactNode; inline?: boolean; className?: string }) {
  const shown = useDelayed();
  const text = children ?? tr("読み込み中…", "Loading…");
  return (
    <div
      role="status"
      aria-busy="true"
      className={cn(
        inline ? "text-xs text-muted-foreground" : "rounded-lg border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground",
        "transition-opacity duration-200",
        shown ? "opacity-100" : "opacity-0",
        className,
      )}
    >
      {text}
    </div>
  );
}

export function ErrorLine({ error }: { error: string | null }) {
  if (error === null) return null;
  return (
    <p role="alert" className="mt-2 whitespace-pre-wrap break-words text-sm text-destructive">
      {error}
    </p>
  );
}

export const STATUS_STYLE: Record<string, string> = {
  running: "bg-primary/15 text-primary",
  pending: "bg-muted text-foreground",
  completed: "bg-primary/10 text-muted-foreground",
  failed: "bg-destructive/15 text-destructive",
  exceeded: "bg-destructive/10 text-destructive",
  pr_failed: "bg-destructive/10 text-destructive",
  open: "bg-primary/15 text-primary",
  active: "bg-primary/15 text-primary",
  done: "bg-primary/10 text-muted-foreground",
};

// Getters, so the label follows the current language each time it is read.
export const STATUS_LABEL: Record<string, string> = {
  get running() { return tr("実行中", "Running"); },
  get pending() { return tr("待機", "Pending"); },
  get completed() { return tr("完了", "Completed"); },
  get failed() { return tr("失敗", "Failed"); },
  get exceeded() { return tr("上限到達", "Limit reached"); },
  get pr_failed() { return tr("PR 失敗", "PR failed"); },
};

export function StatusBadge({ status }: { status: string }) {
  return (
    <span className={cn("inline-flex shrink-0 items-center rounded px-1.5 py-0.5 text-[11px] font-medium", STATUS_STYLE[status] ?? "bg-muted text-muted-foreground")}>
      {STATUS_LABEL[status] ?? status}
    </span>
  );
}

export function Section({ title, actions, children }: { title: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <section className="mt-5">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-x-2 gap-y-1.5">
        <h2 className="shrink-0 text-sm font-semibold">{title}</h2>
        {actions}
      </div>
      {children}
    </section>
  );
}

export function Textarea(props: React.TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return (
    <textarea
      {...props}
      className={cn(
        "w-full rounded-md border border-border bg-background px-3 py-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring",
        props.className,
      )}
    />
  );
}

export function Select({ value, onChange, options, label, className, disabled }: { value: string; onChange: (value: string) => void; options: Array<{ value: string; label: string }>; label: string; className?: string; disabled?: boolean }) {
  return (
    <select
      aria-label={label}
      value={value}
      disabled={disabled}
      onChange={(event) => onChange(event.target.value)}
      className={cn("h-8 min-w-0 max-w-full rounded-md border border-border bg-background px-2 text-sm max-md:pointer-coarse:h-9", className)}
    >
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  );
}

/** Shared action keys with an action running (see useAction's `sharedKey`). */
const sharedRunning = new Set<string>();

/**
 * One action at a time: a second press (or Enter and a click) while one runs is
 * ignored, even before the disabled buttons have re-rendered. With `sharedKey`,
 * components acting on the same thing (a task's detail and its panels) also
 * wait for each other: a press while another of them runs says so instead.
 */
export function useAction(sharedKey?: string) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const running = useRef(false);
  const run = useCallback(async (name: string, fn: () => Promise<unknown>) => {
    if (running.current) return undefined;
    if (sharedKey && sharedRunning.has(sharedKey)) {
      setError(tr("ほかの操作を実行中です。終わってからもう一度押してください。", "Another action is running. Wait for it to finish, then try again."));
      return undefined;
    }
    running.current = true;
    if (sharedKey) sharedRunning.add(sharedKey);
    setBusy(name);
    setError(null);
    try {
      return await fn();
    } catch (cause) {
      setError(errorText(cause));
      return undefined;
    } finally {
      running.current = false;
      if (sharedKey) sharedRunning.delete(sharedKey);
      setBusy(null);
    }
  }, [sharedKey]);
  return { busy, error, setError, run };
}


// ---------------------------------------------------------------------------
// Results that survive remounts (switching TAKT tabs), so a view shows what it
// showed last while it reloads, instead of 「読み込み中…」 every time.

const viewCache = new Map<string, unknown>();

export function peekCache<T>(key: string): T | null {
  return (viewCache.get(key) as T | undefined) ?? null;
}

export function remember<T>(key: string, value: T): T {
  viewCache.set(key, value);
  return value;
}

/** useState for loaded data: starts from the last value for `key` (none for a new key), and remembers every value set. */
export function useCachedState<T>(key: string | null): [T | null, (next: T | null | ((previous: T | null) => T | null)) => void] {
  const [entry, setEntry] = useState<{ key: string | null; value: T | null }>(() => ({ key, value: key ? peekCache<T>(key) : null }));
  // Another key (another project): start from that key's last value.
  const value = entry.key === key ? entry.value : key ? peekCache<T>(key) : null;
  const set = useCallback(
    (next: T | null | ((previous: T | null) => T | null)) => {
      setEntry((current) => {
        const previous = current.key === key ? current.value : key ? peekCache<T>(key) : null;
        const resolved = typeof next === "function" ? (next as (previous: T | null) => T | null)(previous) : next;
        if (key && resolved !== null) viewCache.set(key, resolved);
        return { key, value: resolved };
      });
    },
    [key],
  );
  return [value, set];
}
