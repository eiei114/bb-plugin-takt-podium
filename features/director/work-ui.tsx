// Work state badges: whether a TAKT conversation's work runs, waits for you,
// failed or is done — on bb's thread rows, in the TAKT sidebar, in the inbox.
//
// Waiting turns yellow after an hour and red after a day; failed is red;
// working spins. Ages read "12分前" / "3日前".
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRpc, type ExperimentalBadge } from "@get-bb/plugin-sdk/app";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import type { rpcContract } from "../../server";
import { formatTime, useBadgeRefresh } from "../../lib/ui";
import type { WorkState } from "./contract";

export const CHAT_PROVIDER_IDS = ["acp-takt-director", "acp-takt-manager"];
const HOUR_MS = 3_600_000;

/** "たった今" / "12分前" / "3時間前" / "2日前", then the date. */
export function ago(iso: string | null | undefined): string {
  if (!iso) return "";
  const diff = Date.now() - Date.parse(iso);
  if (!Number.isFinite(diff)) return "";
  if (diff < 60_000) return "たった今";
  if (diff < HOUR_MS) return `${Math.floor(diff / 60_000)}分前`;
  if (diff < 24 * HOUR_MS) return `${Math.floor(diff / HOUR_MS)}時間前`;
  if (diff < 30 * 24 * HOUR_MS) return `${Math.floor(diff / (24 * HOUR_MS))}日前`;
  return formatTime(iso);
}

/** How long since: "12分" / "3時間" / "2日". */
export function elapsed(iso: string | null | undefined): string {
  if (!iso) return "";
  const diff = Date.now() - Date.parse(iso);
  if (!Number.isFinite(diff) || diff < 60_000) return "";
  if (diff < HOUR_MS) return `${Math.floor(diff / 60_000)}分`;
  if (diff < 24 * HOUR_MS) return `${Math.floor(diff / HOUR_MS)}時間`;
  return `${Math.floor(diff / (24 * HOUR_MS))}日`;
}

/** Waiting since `iso`: info under an hour, warning under a day, critical after. */
export function waitTone(iso: string | null | undefined): WorkState["tone"] {
  const at = iso ? Date.parse(iso) : NaN;
  if (Number.isNaN(at)) return "info";
  const age = Date.now() - at;
  return age >= 24 * HOUR_MS ? "critical" : age >= HOUR_MS ? "warning" : "info";
}

export const TONE_TEXT: Record<WorkState["tone"], string> = {
  none: "text-muted-foreground",
  info: "text-primary",
  warning: "text-amber-600 dark:text-amber-400",
  critical: "text-red-600 dark:text-red-400",
  success: "text-emerald-600 dark:text-emerald-400",
};
export const TONE_CHIP: Record<WorkState["tone"], string> = {
  none: "bg-muted text-muted-foreground",
  info: "bg-primary/15 text-primary",
  warning: "bg-amber-500/20 text-amber-700 dark:text-amber-400",
  critical: "bg-red-500/15 text-red-700 dark:text-red-400",
  success: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400",
};

const ICON: Record<WorkState["state"], string> = { working: "Spinner", waiting: "AlertTriangle", failed: "AlertTriangle", done: "Check", idle: "Check" };

function tooltip(work: WorkState): string {
  const parts = [work.label, work.detail, work.busy && work.state !== "working" ? "作業も進行中" : null, work.since ? `${ago(work.since)}から（${formatTime(work.since)}）` : null, work.lastAt ? `最後の動き: ${ago(work.lastAt)}` : null];
  return parts.filter(Boolean).join(" · ");
}

/** The state with its age: "作業中 12分", "あなた待ち 3時間" (yellow / red), "失敗 2日前". Idle shows its last activity. */
export function WorkBadge({ work, className }: { work: WorkState | null | undefined; className?: string }) {
  if (!work) return null;
  if (work.state === "idle") {
    return work.lastAt ? <span className={cn("shrink-0 text-[10px] text-muted-foreground", className)} title={tooltip(work)}>{ago(work.lastAt)}</span> : null;
  }
  const time = work.state === "done" || work.state === "failed" ? ago(work.since) : elapsed(work.since);
  return (
    <span className={cn("inline-flex shrink-0 items-center gap-1", className)} title={tooltip(work)}>
      {/* Waiting for you (or failed) does not stop running work: keep the wheel turning beside it. */}
      {work.busy && work.state !== "working" ? <Icon name="Spinner" className="size-3 animate-spin text-primary" aria-label="作業中" /> : null}
      <span className={cn("inline-flex items-center gap-1 rounded px-1 text-[10px] leading-4", TONE_CHIP[work.tone])}>
        <Icon name={ICON[work.state]} className={cn("size-3", work.state === "working" && "animate-spin")} />
        {work.label}
        {time ? <span className="opacity-80">{time}</span> : null}
      </span>
    </span>
  );
}

// ---------------------------------------------------------------------------
// bb's thread rows (Organize → Rows → Metadata)

interface RowThread {
  id: string;
  projectId: string;
  providerId: string;
}

/** Work states of every director / manager chat thread a list may draw, in one batch, refreshed every 20 s. */
export function useThreadRowWork(input: { threads: readonly RowThread[] }): Record<string, WorkState> {
  const rpc = useRpc<typeof rpcContract>();
  const threads = useMemo(
    () => input.threads.filter((thread) => CHAT_PROVIDER_IDS.includes(thread.providerId)).map((thread) => ({ id: thread.id, projectId: thread.projectId })),
    [input.threads],
  );
  const key = threads.map((thread) => thread.id).join(",");
  const latest = useRef(threads);
  latest.current = threads;
  const [work, setWork] = useState<Record<string, WorkState>>({});
  // Only the newest answer is applied (the thread list may change while one is in flight).
  const seq = useRef(0);
  const refresh = useCallback(() => {
    const list = latest.current;
    const id = ++seq.current;
    if (list.length === 0) {
      setWork({});
      return Promise.resolve();
    }
    return rpc.call("chat_thread_work", { threads: list.slice(0, 400) }).then((result) => {
      if (id === seq.current) setWork(result.threads);
    });
  }, [rpc]);
  // Polls, and asks again at once when TAKT state changes (a question answered, a goal done).
  useBadgeRefresh(refresh, 20_000);
  useEffect(() => {
    void refresh().catch(() => undefined);
  }, [refresh, key]);
  return work;
}

export function ThreadRowWork({ thread, data }: { thread: RowThread; data: Record<string, WorkState> }) {
  const work = data[thread.id];
  if (!work) return null;
  return <WorkBadge work={work} />;
}

// ---------------------------------------------------------------------------
// Nav badge for TAKT Director: failures first, then running work.

export function useDirectorWorkBadge(): ExperimentalBadge | null {
  const rpc = useRpc<typeof rpcContract>();
  const [summary, setSummary] = useState<{ working: number; failed: number } | null>(null);
  useBadgeRefresh(() => rpc.call("work_summary", {}).then((result) => setSummary(result)), 20_000);
  if (!summary) return null;
  if (summary.failed > 0) return { count: summary.failed, tone: "critical", label: `TAKT: 失敗したゴール ${summary.failed} 件` };
  if (summary.working > 0) return { text: "作業中", tone: "neutral", label: `TAKT: 作業中 ${summary.working} 件` };
  return null;
}
