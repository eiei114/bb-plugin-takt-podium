// Live view, notifications and the cross-project overview.
//
// - LiveRunPanel: a running run's step path, iteration, history and output.
// - useTaktBadge: the sidebar badge (running count; failures not yet seen).
// - OverviewTab: TAKT state across every bb project.
// - RunUsage: tokens and cost TAKT recorded for a run.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { experimental_useSidebarNavigation, useRealtime, useRpc } from "@get-bb/plugin-sdk/app";
import type { ExperimentalBadge } from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import type { rpcContract } from "../../server";
import { callTakt, EmptyState, ErrorLine, errorText, formatTime, LoadingState, Section, StatusBadge, str, TAKT_CHANGED, useCachedState } from "../../lib/ui";
import type { Json, Rpc } from "../../lib/ui";
import { tr, useLang } from "../../lib/i18n";
import { LIVE_CHANGED } from "./contract";
import type { LiveTail, OverviewProject, RunUsageData, TailLine } from "./contract";

// ---------------------------------------------------------------------------
// Formatting

function duration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (hours > 0) return tr(`${hours}時間${minutes}分`, `${hours}h ${minutes}m`);
  if (minutes > 0) return tr(`${minutes}分${String(seconds).padStart(2, "0")}秒`, `${minutes}m ${String(seconds).padStart(2, "0")}s`);
  return tr(`${seconds}秒`, `${seconds}s`);
}

function ago(iso: string | null, now: number): string {
  if (!iso) return "";
  const value = Date.parse(iso);
  if (Number.isNaN(value)) return "";
  const diff = now - value;
  if (diff < 60_000) return tr("たった今", "just now");
  if (diff < 3_600_000) {
    const n = Math.floor(diff / 60_000);
    return tr(`${n}分前`, `${n}m ago`);
  }
  if (diff < 86_400_000) {
    const n = Math.floor(diff / 3_600_000);
    return tr(`${n}時間前`, `${n}h ago`);
  }
  const days = Math.floor(diff / 86_400_000);
  return tr(`${days}日前`, `${days}d ago`);
}

function tokens(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 10_000) return `${Math.round(value / 1000)}k`;
  if (value >= 1000) return `${(value / 1000).toFixed(1)}k`;
  return String(value);
}

function dollars(value: number | null): string {
  if (value === null) return "—";
  return value < 0.01 && value > 0 ? "<$0.01" : `$${value.toFixed(2)}`;
}

function useNow(intervalMs: number, active = true): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return undefined;
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs, active]);
  return now;
}

// ---------------------------------------------------------------------------
// B1: live progress of a running run

const POLL_MS = 3000;
const MAX_LINES = 500;
const LINE_STYLE: Record<TailLine["kind"], string> = {
  text: "text-foreground",
  tool: "text-primary",
  result: "text-muted-foreground",
  info: "text-muted-foreground italic",
};

interface Row extends TailLine {
  id: number;
}

interface LogCursor {
  file: string | null;
  offset: number;
  step: string | null;
  id: number;
}

/**
 * A run's log as last shown (lines and where reading stopped), so opening the
 * task again continues it instead of starting from an empty box and filling it.
 */
const liveLogs = new Map<string, { rows: Row[]; cursor: LogCursor }>();
const MAX_KEPT_LOGS = 20;

function keepLog(key: string, rows: Row[], cursor: LogCursor): void {
  liveLogs.delete(key);
  liveLogs.set(key, { rows, cursor: { ...cursor } });
  while (liveLogs.size > MAX_KEPT_LOGS) {
    const oldest = liveLogs.keys().next().value;
    if (oldest === undefined) break;
    liveLogs.delete(oldest);
  }
}

/** Shown inside a running task's detail. */
export function LiveRunPanel({ rpc, projectId, runSlug }: { rpc: Rpc; projectId: string; runSlug: string }) {
  // The run's state as last shown, while it is asked again (opening the task again, switching tabs).
  const [summary, setSummary] = useCachedState<Json>(`live:run:${projectId}:${runSlug}`);
  const [tail, setTail] = useCachedState<LiveTail>(`live:tail:${projectId}:${runSlug}`);
  const logKey = `${projectId}:${runSlug}`;
  const [rows, setRows] = useState<Row[]>(() => liveLogs.get(logKey)?.rows ?? []);
  const rowsRef = useRef(rows);
  const [error, setError] = useState<string | null>(null);
  const [ended, setEnded] = useState(false);
  const cursor = useRef<LogCursor>({ file: null, offset: 0, step: null, id: 0 });
  const logRef = useRef<HTMLDivElement | null>(null);
  const stickToBottom = useRef(true);
  const now = useNow(1000, !ended);

  useEffect(() => {
    // Continue the log shown last time for this run, or start it.
    const kept = liveLogs.get(logKey);
    cursor.current = kept ? { ...kept.cursor } : { file: null, offset: 0, step: null, id: 0 };
    rowsRef.current = kept?.rows ?? [];
    setRows(rowsRef.current);
    setEnded(false);
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const tick = async () => {
      if (cancelled) return;
      if (typeof document !== "undefined" && document.hidden) {
        timer = setTimeout(tick, POLL_MS);
        return;
      }
      let finished = false;
      try {
        const [run, next] = await Promise.all([
          callTakt<Json>(rpc, projectId, "takt_get_run", { runSlug, limit: 50 }),
          rpc.call("live_tail", { projectId, runSlug, file: cursor.current.file, offset: cursor.current.offset, step: cursor.current.step }),
        ]);
        if (cancelled) return;
        setSummary(run);
        setTail(next);
        setError(null);
        const fileChanged = next.file !== cursor.current.file;
        const added: Row[] = [];
        if (fileChanged && cursor.current.file !== null && next.step) {
          added.push({ kind: "info", text: `── ${next.step} ──`, id: cursor.current.id++ });
        }
        for (const line of next.lines) added.push({ ...line, id: cursor.current.id++ });
        cursor.current.file = next.file;
        cursor.current.offset = next.offset;
        cursor.current.step = next.step;
        const nextRows = next.reset ? added.slice(-MAX_LINES) : added.length > 0 ? [...rowsRef.current, ...added].slice(-MAX_LINES) : rowsRef.current;
        if (nextRows !== rowsRef.current) {
          rowsRef.current = nextRows;
          setRows(nextRows);
        }
        keepLog(logKey, nextRows, cursor.current);
        finished = str(run.status) !== "running";
      } catch (cause) {
        if (cancelled) return;
        setError(errorText(cause));
      }
      if (finished) {
        setEnded(true);
        return;
      }
      timer = setTimeout(tick, POLL_MS);
    };
    void tick();
    return () => {
      cancelled = true;
      if (timer !== null) clearTimeout(timer);
    };
  }, [rpc, projectId, runSlug, logKey, setSummary, setTail]);

  useEffect(() => {
    const element = logRef.current;
    if (element && stickToBottom.current) element.scrollTop = element.scrollHeight;
  }, [rows]);

  if (summary === null) {
    return error ? <ErrorLine error={error} /> : <LoadingState inline className="mt-3">{tr("実行状況を読み込み中…", "Loading run status…")}</LoadingState>;
  }

  const path = ((summary.currentStepPath as Json[] | undefined) ?? []).map((part) => str(part.step)).filter((part) => part !== "");
  const stepStartedAt = Date.parse(str(summary.currentStepStartedAt));
  const history = (summary.stepLogs as Json[] | undefined) ?? [];
  const iteration = typeof summary.currentIteration === "number" ? summary.currentIteration : tail?.progress.currentIteration ?? null;
  const maxSteps = tail?.progress.maxSteps ?? null;
  const running = str(summary.status) === "running";
  const idle = tail?.idleSeconds ?? null;

  return (
    <div className="mt-3 rounded-lg border border-border bg-card p-3 text-sm">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="inline-flex items-center gap-1.5 font-medium">
          <Icon name={running ? "Spinner" : "Check"} className={cn("size-3.5", running ? "animate-spin text-primary" : "text-muted-foreground")} />
          {running ? tr("実行中", "Running") : tr("終了しました", "Finished")}
        </span>
        <span className="min-w-0 truncate font-mono text-xs text-muted-foreground" title={path.join(" › ")}>
          {path.length > 0 ? path.join(" › ") : str(summary.currentStep)}
        </span>
        {iteration !== null ? (
          <span className="text-xs text-muted-foreground">
            {tr("反復", "Iteration")} {iteration}
            {maxSteps !== null ? ` / ${maxSteps}` : ""}
          </span>
        ) : null}
        {running && !Number.isNaN(stepStartedAt) ? <span className="text-xs text-muted-foreground">{tr("このステップ", "This step")} {duration(now - stepStartedAt)}</span> : null}
      </div>

      {history.length > 0 ? (
        <ol className="mt-2 flex flex-wrap gap-1.5" aria-label={tr("完了したステップ", "Completed steps")}>
          {history.map((entry, index) => (
            <li
              key={`${index}-${str(entry.step)}`}
              title={`${str(entry.persona)} · ${formatTime(entry.timestamp)}`}
              className="inline-flex items-center gap-1 rounded bg-muted px-1.5 py-0.5 text-[11px]"
            >
              <Icon name={str(entry.status) === "done" ? "CircleCheck" : "CircleX"} className="size-3 text-muted-foreground" />
              {str(entry.step)}
            </li>
          ))}
        </ol>
      ) : null}

      <div
        ref={logRef}
        onScroll={(event) => {
          const element = event.currentTarget;
          stickToBottom.current = element.scrollHeight - element.scrollTop - element.clientHeight < 40;
        }}
        role="log"
        aria-label={tr("実行中のステップの出力", "Output of the running step")}
        className="mt-3 max-h-64 overflow-y-auto rounded-md border border-border bg-background p-2 font-mono text-xs leading-5"
      >
        {rows.length === 0 ? (
          <p className="text-muted-foreground">{tail?.file ? tr("出力を待っています…", "Waiting for output…") : tr("このステップの出力はまだありません。", "No output for this step yet.")}</p>
        ) : (
          rows.map((row) => (
            <div key={row.id} className={cn("whitespace-pre-wrap break-words", LINE_STYLE[row.kind], row.kind === "result" && "pl-3")}>
              {row.kind === "tool" ? "▶ " : ""}
              {row.text}
            </div>
          ))
        )}
      </div>
      {running && idle !== null && idle > 90 ? (
        <p className="mt-1 text-xs text-muted-foreground">{tr(`${duration(idle * 1000)}前から出力がありません。レポート作成や判定の最中かもしれません。`, `No output for ${duration(idle * 1000)}. It may be writing a report or making a judgment.`)}</p>
      ) : null}
      <ErrorLine error={error} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// B2: sidebar badge

const SEEN_KEY = "bb-plugin-takt.liveSeenAt";
const SEEN_EVENT = "bb-plugin-takt:seen";

function readSeenAt(): number {
  try {
    const stored = Number(window.localStorage.getItem(SEEN_KEY));
    return Number.isFinite(stored) ? stored : 0;
  } catch {
    return 0;
  }
}

function markSeen(): void {
  try {
    window.localStorage.setItem(SEEN_KEY, String(Date.now()));
  } catch {
    // Per-viewer convenience only.
  }
  window.dispatchEvent(new Event(SEEN_EVENT));
}

function useOverview(rpc: Rpc, options: { pollMs?: number } = {}) {
  const [data, setData] = useCachedState<{ projects: OverviewProject[]; updatedAt: string | null }>("live:overview");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const load = useCallback(
    (refresh = false) => {
      setLoading(true);
      rpc.call("live_overview", { refresh }).then(
        (result) => {
          if (!alive.current) return;
          setData(result);
          setError(null);
          setLoading(false);
        },
        (cause) => {
          if (!alive.current) return;
          setError(errorText(cause));
          setLoading(false);
        },
      );
    },
    [rpc],
  );
  useEffect(() => {
    load();
    if (!options.pollMs) return undefined;
    const timer = setInterval(() => load(), options.pollMs);
    return () => clearInterval(timer);
  }, [load, options.pollMs]);
  useRealtime(LIVE_CHANGED, () => load());
  return { data, error, loading, reload: () => load(true) };
}

/** navPanel badge: failures since the TAKT page was last open, else the number of running tasks. */
export function useTaktBadge(): ExperimentalBadge | null {
  const rpc = useRpc<typeof rpcContract>();
  // live_overview answers from the monitor's memory (cheap); LIVE_CHANGED also reloads it at once.
  const { data } = useOverview(rpc, { pollMs: 30_000 });
  useLang();
  const navigation = experimental_useSidebarNavigation();
  const onTaktPage = navigation.activeItemId?.endsWith("/takt") === true;
  const [seenAt, setSeenAt] = useState(readSeenAt);
  const [baselineSet, setBaselineSet] = useState(false);

  useEffect(() => {
    const update = () => setSeenAt(readSeenAt());
    window.addEventListener(SEEN_EVENT, update);
    return () => window.removeEventListener(SEEN_EVENT, update);
  }, []);
  // First run on this browser: start counting from now, not from old failures.
  useEffect(() => {
    if (readSeenAt() === 0) markSeen();
    setBaselineSet(true);
  }, []);

  const unseen = data
    ? data.projects.reduce((sum, project) => sum + project.recentFailures.filter((failure) => Date.parse(failure.at) > seenAt).length, 0)
    : 0;
  const running = data ? data.projects.reduce((sum, project) => sum + project.running, 0) : 0;

  // Looking at the TAKT page counts as having seen what failed.
  useEffect(() => {
    if (onTaktPage && unseen > 0) markSeen();
  }, [onTaktPage, unseen]);

  if (!baselineSet) return null;
  if (unseen > 0 && !onTaktPage) return { count: unseen, tone: "critical", label: tr(`TAKT: 未確認の失敗 ${unseen} 件`, `TAKT: ${unseen} unseen ${unseen === 1 ? "failure" : "failures"}`) };
  if (running > 0) return { count: running, tone: "neutral", label: tr(`TAKT: 実行中 ${running} 件`, `TAKT: ${running} running`) };
  return null;
}

// ---------------------------------------------------------------------------
// H2: overview of every project

function Count({ label, value, tone }: { label: string; value: number; tone?: "danger" | "primary" }) {
  if (value === 0) return null;
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium",
        tone === "danger" ? "bg-destructive/15 text-destructive" : tone === "primary" ? "bg-primary/15 text-primary" : "bg-muted text-foreground",
      )}
    >
      {label} {value}
    </span>
  );
}

// A project card's inline actions: 24px tall on a mouse (unchanged), 36px on a
// phone's touch screen, where a 24px target next to the card body is a miss
// that opens the project instead of doing what was tapped.
const CARD_ACTION_CLASS =
  "h-6 px-2 text-xs text-muted-foreground max-md:pointer-coarse:h-9 max-md:pointer-coarse:px-3";
// 4px apart on a mouse; 8px on a coarse pointer, so a miss never lands on the
// neighbouring action. The pair stays inside the card's stopPropagation span.
const CARD_ACTIONS_GAP_CLASS = "flex shrink-0 gap-1 max-md:pointer-coarse:gap-2";

/** The "全プロジェクト" tab: TAKT state across every bb project. */
export function OverviewTab({ rpc, onOpenProject, onCleanup }: { rpc: Rpc; onOpenProject: (projectId: string) => void; onCleanup?: (projectId: string) => void }) {
  const { data, error, loading, reload } = useOverview(rpc);
  const now = useNow(30_000);
  useEffect(() => {
    markSeen();
  }, []);
  // Projects you no longer follow: hidden here (the plugin's storage only); nothing is deleted.
  // Until they are known the list waits, so archived projects do not show and then vanish.
  const [archivedIds, setArchivedIds] = useCachedState<string[]>("archived:projects");
  const archived = useMemo(() => new Set(archivedIds ?? []), [archivedIds]);
  const [showArchived, setShowArchived] = useState(false);
  useEffect(() => {
    rpc.call("archive_get", { scope: "projects" }).then(
      (result) => setArchivedIds(result.ids),
      () => setArchivedIds((current) => current ?? []),
    );
  }, [rpc, setArchivedIds]);
  const setArchive = (id: string, value: boolean) =>
    void rpc.call("archive_set", { scope: "projects", ids: [id], archived: value }).then((result) => setArchivedIds(result.ids), () => undefined);
  const projects = (data?.projects ?? []).filter((project) => showArchived || !archived.has(project.id));
  const archivedCount = (data?.projects ?? []).filter((project) => archived.has(project.id)).length;

  return (
    <div>
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">{tr("TAKT を使っているプロジェクトの状況です。対応が必要なものから順に並びます。", "The status of projects that use TAKT, with those needing attention first.")}</p>
        {archivedCount > 0 ? (
          <Button size="sm" variant={showArchived ? "secondary" : "ghost"} className="ml-auto" onClick={() => setShowArchived((value) => !value)}>
            <Icon name="Archive" className="size-3.5" />
            {tr(`アーカイブ済み（${archivedCount}）${showArchived ? "を隠す" : "を表示"}`, `${showArchived ? "Hide" : "Show"} archived (${archivedCount})`)}
          </Button>
        ) : null}
        <Button size="sm" variant="ghost" onClick={reload} disabled={loading} aria-label={tr("再読み込み", "Reload")}>
          <Icon name={loading ? "Spinner" : "ArrowReloadHorizontal"} className={cn("size-3.5", loading && "animate-spin")} />
        </Button>
      </div>
      <ErrorLine error={error} />
      {data === null || archivedIds === null ? (
        error ? null : <LoadingState className="mt-3" />
      ) : data.projects.length === 0 ? (
        <EmptyState>{tr("TAKT を使っているプロジェクトはまだありません。", "No projects use TAKT yet.")}</EmptyState>
      ) : (
        <ul className="mt-3 space-y-2">
          {projects.map((project) => (
            <li key={project.id} className={cn(archived.has(project.id) && "opacity-60")}>
              {/* The card opens the project; its actions sit in the header row, beside the runner state. */}
              <div
                role="button"
                tabIndex={0}
                onClick={() => onOpenProject(project.id)}
                onKeyDown={(event) => {
                  if (event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) {
                    event.preventDefault();
                    onOpenProject(project.id);
                  }
                }}
                className="block w-full cursor-pointer rounded-lg border border-border bg-card p-3 text-left hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="font-medium">{project.name}</span>
                  {project.machine ? <span className="text-xs text-muted-foreground">{project.machine}</span> : null}
                  <Count label={tr("実行中", "Running")} value={project.running} tone="primary" />
                  <Count label={tr("待機", "Pending")} value={project.pending} />
                  <Count label={tr("失敗", "Failed")} value={project.failed} tone={project.recentFailures.length > 0 ? "danger" : undefined} />
                  <Count label={tr("停止している可能性", "Possibly stalled")} value={project.stale} tone="danger" />
                  <span className="ml-auto inline-flex items-center gap-1 text-[11px] text-muted-foreground">
                    <Icon name={project.runnerRunning ? "Play" : "Square"} className="size-3" />
                    {project.runnerRunning ? tr(`ランナー ${project.runnerMode ?? ""}`, `Runner ${project.runnerMode ?? ""}`).trim() : tr("ランナー停止中", "Runner stopped")}
                  </span>
                  <span className={CARD_ACTIONS_GAP_CLASS} onClick={(event) => event.stopPropagation()} onKeyDown={(event) => event.stopPropagation()}>
                    {onCleanup ? (
                      <Button size="sm" variant="ghost" className={CARD_ACTION_CLASS} onClick={() => onCleanup(project.id)}>
                        <Icon name="Trash2" className="size-3" />
                        {tr("片付け", "Clean up")}
                      </Button>
                    ) : null}
                    <Button size="sm" variant="ghost" className={CARD_ACTION_CLASS} onClick={() => setArchive(project.id, !archived.has(project.id))}>
                      <Icon name="Archive" className="size-3" />
                      {archived.has(project.id) ? tr("戻す", "Restore") : tr("アーカイブ", "Archive")}
                    </Button>
                  </span>
                </div>
                <p className="mt-0.5 truncate text-xs text-muted-foreground">{project.root}</p>
                {project.runningTasks.length > 0 ? (
                  <ul className="mt-2 space-y-0.5 text-xs">
                    {project.runningTasks.slice(0, 3).map((task) => (
                      <li key={task.name} className="flex items-center gap-1.5">
                        <Icon name="Spinner" className="size-3 animate-spin text-primary" />
                        <span className="truncate">{task.name}</span>
                        {task.step ? <span className="font-mono text-muted-foreground">{task.step}</span> : null}
                      </li>
                    ))}
                  </ul>
                ) : null}
                {project.recentFailures.length > 0 ? (
                  <ul className="mt-2 space-y-0.5 text-xs">
                    {project.recentFailures.slice(0, 3).map((failure) => (
                      <li key={`${failure.name}-${failure.at}`} className="flex items-center gap-1.5">
                        <StatusBadge status={failure.status} />
                        <span className="truncate">{failure.name}</span>
                        <span className="shrink-0 text-muted-foreground">{ago(failure.at, now)}</span>
                      </li>
                    ))}
                  </ul>
                ) : null}
                {project.latestName ? (
                  <p className="mt-2 flex items-center gap-1.5 text-xs text-muted-foreground">
                    {tr("最新:", "Latest:")} <span className="truncate text-foreground">{project.latestName}</span>
                    {project.latestStatus ? <StatusBadge status={project.latestStatus} /> : null}
                    <span className="shrink-0">{ago(project.latestAt, now)}</span>
                  </p>
                ) : (
                  <p className="mt-2 text-xs text-muted-foreground">{tr("タスクはまだありません。", "No tasks yet.")}</p>
                )}
                {project.error ? <p className="mt-1 text-xs text-destructive">{tr("最後の更新に失敗しました（表示は前回の内容）: ", "The last update failed (showing the previous content): ")}{project.error}</p> : null}
              </div>
            </li>
          ))}
        </ul>
      )}
      {data?.updatedAt ? <p className="mt-3 text-[11px] text-muted-foreground">{tr(`更新: ${formatTime(data.updatedAt)}（約 1 分ごとに自動で確認）`, `Updated: ${formatTime(data.updatedAt)} (checked automatically about every minute)`)}</p> : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// B3: usage of one run

const USAGE_HINT = `observability:
  enabled: true
  monitor: true
  usage_events_phase: true`;

const SOURCE_LABEL: Record<NonNullable<RunUsageData["source"]>, string> = {
  monitor: "monitor.json",
  "usage-events-phase": "usage events（phase）",
  "usage-events": "usage events",
};

/** Token and cost usage for one run (shown in every task's detail). */
export function RunUsage({ rpc, projectId, runSlug }: { rpc: Rpc; projectId: string; runSlug: string }) {
  // As last shown for this run, while it is asked again.
  const [usage, setUsage] = useCachedState<RunUsageData>(`usage:${projectId}:${runSlug}`);
  const [error, setError] = useState<string | null>(null);
  const last = useRef(0);

  const load = useCallback(() => {
    last.current = Date.now();
    rpc.call("run_usage", { projectId, runSlug }).then(
      (result) => {
        setUsage(result);
        setError(null);
      },
      (cause) => setError(errorText(cause)),
    );
  }, [rpc, projectId, runSlug, setUsage]);
  useEffect(() => {
    load();
  }, [load]);
  // A run in progress writes usage as it goes; look again when .takt changes, at most every 15 s.
  useRealtime(TAKT_CHANGED, () => {
    if (usage?.recorded && Date.now() - last.current > 15_000) load();
  });

  if (error) return <ErrorLine error={error} />;
  if (usage === null) return null;

  if (!usage.recorded) {
    return (
      <Section title={tr("トークンと費用", "Tokens and cost")}>
        <div className="rounded-lg border border-dashed border-border p-3 text-xs text-muted-foreground">
          <p>{tr("この実行には使用量の記録がありません。~/.takt/config.yaml に次の設定を追加すると、今後の実行から記録されます。", "No usage was recorded for this run. Add the following to ~/.takt/config.yaml to record it from future runs.")}</p>
          <pre className="mt-2 overflow-x-auto rounded bg-muted p-2 font-mono text-foreground">{USAGE_HINT}</pre>
          {usage.missingCalls > 0 ? <p className="mt-2">{tr(`プロバイダーが使用量を返さなかった呼び出し: ${usage.missingCalls} 件`, `Calls where the provider returned no usage: ${usage.missingCalls}`)}</p> : null}
        </div>
      </Section>
    );
  }

  const { totals } = usage;
  return (
    <Section title={tr("トークンと費用", "Tokens and cost")}>
      <div className="rounded-lg border border-border bg-card p-3 text-sm">
        <div className="flex flex-wrap gap-x-4 gap-y-1">
          <span>
            {tr("入力", "Input")} <strong>{tokens(totals.inputTokens)}</strong>
          </span>
          <span>
            {tr("出力", "Output")} <strong>{tokens(totals.outputTokens)}</strong>
          </span>
          {totals.cachedInputTokens > 0 ? (
            <span>
              {tr("キャッシュ", "Cached")} <strong>{tokens(totals.cachedInputTokens)}</strong>
            </span>
          ) : null}
          <span title={tr("TAKT の推定値。料金情報がないモデルは「—」です", "TAKT's estimate. Models without pricing information show \"—\".")}>
            {tr("費用", "Cost")} <strong>{dollars(totals.costUsd)}</strong>
            {totals.costUsd !== null ? tr("（推定）", " (estimated)") : ""}
          </span>
        </div>
        {usage.byStep.length > 1 || usage.byStep.some((row) => row.model !== "-") ? (
          <details className="mt-2">
            <summary className="cursor-pointer text-xs text-muted-foreground">{tr("ステップ別", "By step")}</summary>
            <div className="mt-1 overflow-x-auto">
              <table className="min-w-full whitespace-nowrap text-xs">
                <thead className="text-left text-muted-foreground">
                  <tr>
                    <th className="py-0.5 pr-3 font-normal">{tr("ステップ", "Step")}</th>
                    <th className="py-0.5 pr-3 font-normal">{tr("モデル", "Model")}</th>
                    <th className="py-0.5 pr-3 text-right font-normal">{tr("入力", "Input")}</th>
                    <th className="py-0.5 pr-3 text-right font-normal">{tr("出力", "Output")}</th>
                    <th className="py-0.5 text-right font-normal">{tr("費用", "Cost")}</th>
                  </tr>
                </thead>
                <tbody>
                  {usage.byStep.map((row) => (
                    <tr key={`${row.step}\0${row.model}`}>
                      <td className="py-0.5 pr-3 font-mono">{row.step}</td>
                      <td className="py-0.5 pr-3 text-muted-foreground">{row.model}</td>
                      <td className="py-0.5 pr-3 text-right">{tokens(row.inputTokens)}</td>
                      <td className="py-0.5 pr-3 text-right">{tokens(row.outputTokens)}</td>
                      <td className="py-0.5 text-right">{dollars(row.costUsd)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        ) : null}
        <p className="mt-2 text-[11px] text-muted-foreground">
          {tr("出典:", "Source:")} {usage.source ? SOURCE_LABEL[usage.source] : ""}
          {usage.missingCalls > 0 ? tr(` · 使用量を取得できなかった ${usage.missingCalls} 件の呼び出しは含みません`, ` · excludes ${usage.missingCalls} ${usage.missingCalls === 1 ? "call" : "calls"} whose usage could not be obtained`) : ""}
        </p>
      </div>
    </Section>
  );
}
