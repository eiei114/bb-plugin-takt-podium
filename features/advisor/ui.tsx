// The "実行前の最適化" panel: the manager's review of pending tasks, and what
// the Tasks tab needs to ask for one before takt run.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Markdown } from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import { tr } from "../../lib/i18n";
import { ErrorLine, errorText, formatTime, Textarea, useAction, useCachedState, WRAP_TEXT_CLASS, type Rpc } from "../../lib/ui";
import type { AdvisorState, AdvisorTask } from "./contract";
import { ChatIcon, useAgentChat } from "../director/ui";

const AUTO_KEY = "bb-plugin-takt.autoAdvise";

// The instructions disclosure is a bare 14px chevron; on a phone's touch screen
// it gets a 36×36px box so a tap on the card's tab row cannot miss it. Every
// utility that changes the box sits behind `max-md:pointer-coarse:`, so the
// mouse rendering (glyph size, spacing, row height) is untouched.
const DISCLOSURE_TAP_TARGET_CLASS =
  "mr-1 text-muted-foreground hover:text-foreground max-md:pointer-coarse:inline-flex max-md:pointer-coarse:min-h-9 max-md:pointer-coarse:min-w-9 max-md:pointer-coarse:items-center max-md:pointer-coarse:justify-center max-md:pointer-coarse:rounded";
// The split proposal's toggle is a whole line, so its width is already ample;
// on a phone it only needs the 36px height, and its label may wrap instead of
// widening the card.
const SPLIT_TOGGLE_CLASS =
  "flex min-w-0 items-center gap-1 text-left text-sm max-md:pointer-coarse:min-h-9 max-md:pointer-coarse:py-1.5";

/** Whether a new task is reviewed right after it is queued (per viewer, on by default). */
export function readAutoAdvise(): boolean {
  try {
    return window.localStorage.getItem(AUTO_KEY) !== "off";
  } catch {
    return true;
  }
}

export function storeAutoAdvise(on: boolean): void {
  try {
    window.localStorage.setItem(AUTO_KEY, on ? "on" : "off");
  } catch {
    // Per-viewer convenience only.
  }
}

/** The review offers something to act on. */
function hasAdvice(task: AdvisorTask): boolean {
  const advice = task.recommendation;
  if (!advice) return false;
  return Boolean(advice.instruction) || (advice.workflow !== null && advice.workflow !== task.original.workflow) || advice.concerns.length > 0 || advice.split !== null;
}

/**
 * Advisor writes (apply / split / reorder / dismiss / stop) of one project run one at a time across the
 * panel and every card, so a second press (or a card and 「すべて適用」 together) cannot act twice.
 * A press while one is running is ignored.
 */
const writing = new Set<string>();
async function exclusive<T>(projectId: string, fn: () => Promise<T>): Promise<T | undefined> {
  if (writing.has(projectId)) return undefined;
  writing.add(projectId);
  try {
    return await fn();
  } finally {
    writing.delete(projectId);
  }
}

export interface Advisor {
  state: AdvisorState | null;
  error: string | null;
  refresh: () => void;
  start: (names: string[] | null) => Promise<string | null>;
  /** Reviews waiting for the user. */
  open: AdvisorTask[];
}

export function useAdvisor(rpc: Rpc, projectId: string, refreshKey: number): Advisor {
  // The last state shown for this project, while it is asked again (switching tabs remounts this).
  const [state, setState] = useCachedState<AdvisorState>(`advisor:${projectId}`);
  const [error, setError] = useState<string | null>(null);
  const refresh = useCallback(() => {
    rpc.call("advisor_state", { projectId }).then(
      (next) => {
        setState(next);
        setError(null);
      },
      (cause) => setError(errorText(cause)),
    );
  }, [rpc, projectId, setState]);
  useEffect(() => {
    refresh();
  }, [refresh, refreshKey]);
  useEffect(() => {
    if (!state?.running) return;
    const timer = setInterval(refresh, 2500);
    return () => clearInterval(timer);
  }, [state?.running, refresh]);

  // One start request at a time (the button, 「全部最適化」 and auto-review after enqueue all come here).
  const starting = useRef(false);
  const start = useCallback(
    async (names: string[] | null) => {
      if (starting.current) return null;
      starting.current = true;
      try {
        const result = await rpc.call("advisor_start", { projectId, names });
        refresh();
        return result.started || result.queued ? null : result.message;
      } catch (cause) {
        return errorText(cause);
      } finally {
        starting.current = false;
      }
    },
    [rpc, projectId, refresh],
  );

  const open = useMemo(
    () => (state?.result?.tasks ?? []).filter((task) => task.status === "done" && !task.applied && !task.dismissed && !task.gone && !task.stale && hasAdvice(task)),
    [state],
  );
  return { state, error, refresh, start, open };
}

// ---------------------------------------------------------------------------
// Panel

export function AdvisorPanel({
  rpc,
  projectId,
  advisor,
  summaries,
  onChanged,
}: {
  rpc: Rpc;
  projectId: string;
  advisor: Advisor;
  /** Task name → its one-line summary, for labels. */
  summaries: Map<string, string>;
  onChanged: () => void;
}) {
  const { state, open } = advisor;
  const { busy, error, setError, run } = useAction();
  const [notice, setNotice] = useState<string | null>(null);
  const result = state?.result ?? null;
  if (!state) return null;
  const running = state.running;
  const reviewing = running ? (result?.tasks ?? []).filter((task) => !task.gone && task.status !== "done" && task.status !== "error") : [];
  const fine = (result?.tasks ?? []).filter((task) => task.status === "done" && !task.gone && !task.stale && !task.applied && !task.dismissed && !hasAdvice(task));
  const failed = (result?.tasks ?? []).filter((task) => task.status === "error" && !task.gone && !task.stale);
  if (state.pending.length === 0 && !running && open.length === 0) return null;

  const optimize = () =>
    run("start", async () => {
      setNotice(null);
      const message = await advisor.start(null);
      if (message) setNotice(message);
    });
  const stop = () => run("stop", () => exclusive(projectId, async () => {
    await rpc.call("advisor_stop", { projectId });
    advisor.refresh();
  }));
  const applyAll = () =>
    run("all", () => exclusive(projectId, async () => {
      const messages: string[] = [];
      for (const task of open) {
        const advice = task.recommendation!;
        const workflow = advice.workflow !== null && advice.workflow !== task.original.workflow ? advice.workflow : null;
        if (!advice.instruction && !workflow) continue;
        const answer = await rpc.call("advisor_apply", { projectId, name: task.name, instruction: advice.instruction, workflow });
        if (!answer.ok) messages.push(`${task.name}: ${answer.message}`);
      }
      if (messages.length > 0) setError(messages.join(" / "));
      advisor.refresh();
      onChanged();
    }));
  const reorder = (order: string[]) =>
    run("reorder", () => exclusive(projectId, async () => {
      const answer = await rpc.call("advisor_reorder", { projectId, order });
      if (!answer.ok) setError(answer.message);
      advisor.refresh();
      onChanged();
    }));

  const applicable = open.filter((task) => task.recommendation?.instruction || (task.recommendation?.workflow ?? null) !== task.original.workflow);
  const rewriting = reviewing.find((task) => task.status === "rewriting");
  const currentLabel =
    result?.phase === "analyzing"
      ? tr(`キュー全体（${reviewing.length} 件）を確認中`, `Checking the whole queue (${reviewing.length} ${reviewing.length === 1 ? "task" : "tasks"})`)
      : rewriting
        ? tr(
            `「${short(summaries.get(rewriting.name) || rewriting.name)}」を TAKT の形式に書き直し中${reviewing.length > 1 ? `、残り ${reviewing.length} 件` : ""}`,
            `Rewriting "${short(summaries.get(rewriting.name) || rewriting.name)}" in TAKT's format${reviewing.length > 1 ? `, ${reviewing.length} left` : ""}`,
          )
        : "";
  const status = running ? tr(`マネージャーが見直しています…${currentLabel ? `（${currentLabel}）` : ""}`, `The manager is reviewing…${currentLabel ? ` (${currentLabel})` : ""}`) : open.length > 0
      ? tr(`推奨が ${open.length} 件あります。適用するまでタスクは変わりません。`, `There ${open.length === 1 ? "is 1 recommendation" : `are ${open.length} recommendations`}. Tasks stay unchanged until you apply them.`)
      : state.unreviewed.length > 0
        ? tr(`見直していない待機中のタスクが ${state.unreviewed.length} 件あります`, `${state.unreviewed.length} pending ${state.unreviewed.length === 1 ? "task has" : "tasks have"} not been reviewed`)
        : tr("待機中のタスクはすべて見直し済みです", "All pending tasks have been reviewed");

  return (
    <div className="mt-3 rounded-lg border border-border bg-card p-3" aria-label={tr("実行前の最適化", "Pre-run optimization")}>
      <div className="flex flex-wrap items-center gap-2">
        <Icon name={running ? "Spinner" : "Bot"} className={cn("size-4 shrink-0 text-muted-foreground", running && "animate-spin text-primary")} />
        <span className="text-sm font-medium">{tr("実行前の最適化", "Pre-run optimization")}</span>
        <span className={cn(WRAP_TEXT_CLASS, "text-sm text-muted-foreground")}>{status}</span>
        {running ? (
          <Button size="sm" variant="outline" disabled={busy !== null} onClick={stop}>
            <Icon name="Square" className="size-3.5" />
            {tr("止める", "Stop")}
          </Button>
        ) : (
          <>
            {applicable.length > 1 ? (
              <Button size="sm" variant="outline" disabled={busy !== null} onClick={applyAll}>
                <Icon name="Check" className="size-3.5" />
                {tr("すべて適用", "Apply all")}
              </Button>
            ) : null}
            <Button size="sm" disabled={busy !== null || state.pending.length === 0} onClick={optimize}>
              <Icon name="Zap" className="size-3.5" />
              {state.unreviewed.length > 0 ? tr("最適化する", "Optimize") : tr("もう一度見直す", "Review again")}
            </Button>
          </>
        )}
      </div>
      {result?.provider ? (
        <p className="mt-1 text-xs text-muted-foreground">
          {tr(
            `TAKT の対話モードと同じプロバイダで見直します（${result.provider}${result.model ? ` · ${result.model}` : ""}）${result.finishedAt ? `。前回 ${formatTime(result.finishedAt)}` : ""}`,
            `Reviews with the same provider as TAKT's conversation mode (${result.provider}${result.model ? ` · ${result.model}` : ""})${result.finishedAt ? `. Last run ${formatTime(result.finishedAt)}` : ""}`,
          )}
        </p>
      ) : (
        <p className="mt-1 text-xs text-muted-foreground">{tr("TAKT の対話モードと同じプロバイダ（runtime.yaml の設定）で見直します。", "Reviews with the same provider as TAKT's conversation mode (set in runtime.yaml).")}</p>
      )}
      <ErrorLine error={error ?? advisor.error ?? (result?.phase === "failed" ? tr(`見直しに失敗しました: ${result.error ?? ""}`, `Review failed: ${result.error ?? ""}`) : null)} />
      {result?.phase === "failed" && state.log.length > 0 ? (
        <pre className="mt-2 max-h-32 overflow-auto rounded bg-muted p-2 text-[11px]">{state.log.join("\n")}</pre>
      ) : null}
      {notice ? <p className="mt-2 text-sm text-muted-foreground">{notice}</p> : null}

      {result && !running && result.notes.length > 0 ? (
        <div className="mt-3">
          <p className="text-xs font-medium text-muted-foreground">{tr("キュー全体への助言", "Advice for the whole queue")}</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-5 text-sm">
            {result.notes.map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>
        </div>
      ) : null}
      {result?.order && !running ? (
        <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
          <span className="text-xs font-medium text-muted-foreground">{tr("おすすめの実行順", "Recommended run order")}</span>
          <ol className={WRAP_TEXT_CLASS}>
            {result.order.map((name, index) => (
              <li key={name} className="truncate" title={summaries.get(name) || name}>
                <span className="text-muted-foreground">{index + 1}.</span> {short(summaries.get(name) || name)}
                <span className="ml-1.5 text-xs text-muted-foreground">{name}</span>
              </li>
            ))}
          </ol>
          <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => reorder(result.order!)}>
            {tr("この順に並べ替える", "Use this order")}
          </Button>
        </div>
      ) : null}

      {open.length > 0 ? (
        <div className="mt-3 space-y-3">
          {open.map((task, index) => (
            <AdvisorCard key={`${task.name}:${task.fingerprint}`} rpc={rpc} projectId={projectId} task={task} summary={summaries.get(task.name) ?? ""} expanded={index === 0} onChanged={() => {
              advisor.refresh();
              onChanged();
            }} />
          ))}
        </div>
      ) : null}
      {failed.length > 0 && !running ? (
        <p className="mt-2 text-xs text-destructive">
          {tr("見直せなかったタスク: ", "Tasks that could not be reviewed: ")}{failed.map((task) => `${task.name}${tr("（", " (")}${task.error ?? tr("不明なエラー", "Unknown error")}${tr("）", ")")}`).join(tr("、", ", "))}
        </p>
      ) : null}
      {fine.length > 0 && !running ? (
        <p className="mt-2 flex items-center gap-1.5 text-xs text-muted-foreground">
          <Icon name="Check" className="size-3.5" />
          {tr("このままで良さそう: ", "Looks fine as is: ")}{fine.map((task) => summaries.get(task.name) || task.name).join(tr("、", ", "))}
        </p>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// One task's review

type View = "proposed" | "original" | "edit";

export function AdvisorCard({
  rpc,
  projectId,
  task,
  summary,
  expanded = true,
  onChanged,
}: {
  rpc: Rpc;
  projectId: string;
  task: AdvisorTask;
  summary: string;
  /** Show the instruction (otherwise behind a toggle). */
  expanded?: boolean;
  onChanged: () => void;
}) {
  const advice = task.recommendation!;
  const [view, setView] = useState<View>(advice.instruction ? "proposed" : "original");
  const [showText, setShowText] = useState(expanded);
  const [draft, setDraft] = useState(advice.instruction ?? task.original.instruction);
  const [showSplit, setShowSplit] = useState(false);
  const { busy, error, setError, run } = useAction();
  const workflowChange = advice.workflow !== null && advice.workflow !== task.original.workflow ? advice.workflow : null;

  const apply = (instruction: string | null, workflow: string | null) =>
    run("apply", () => exclusive(projectId, async () => {
      const answer = await rpc.call("advisor_apply", { projectId, name: task.name, instruction, workflow });
      if (!answer.ok) {
        setError(answer.message);
        return;
      }
      onChanged();
    }));
  const split = () =>
    run("split", () => exclusive(projectId, async () => {
      const answer = await rpc.call("advisor_split", { projectId, name: task.name, parts: advice.split!, workflow: advice.workflow });
      if (!answer.ok) {
        setError(answer.message);
        return;
      }
      onChanged();
    }));
  const dismiss = () =>
    run("dismiss", () => exclusive(projectId, async () => {
      await rpc.call("advisor_dismiss", { projectId, name: task.name });
      onChanged();
    }));
  // Large or mixed work: let TAKT's director turn it into a goal for the manager.
  const [handedOff, setHandedOff] = useState<string | null>(null);
  const chat = useAgentChat(rpc);
  const toDirector = () =>
    run("director", async () => {
      const projects = await rpc.call("projects_list");
      const root = projects.projects.find((project) => project.id === projectId)?.root;
      if (!root) {
        setError(tr("プロジェクトの場所が分かりません", "Cannot find the project location"));
        return;
      }
      const body = advice.instruction ?? task.original.instruction;
      const text = tr(`次のタスクを ${root} のゴールとして進めたいです。担当のマネージャーで登録案を作ってください。\n\n---\n${body}`, `I want to pursue the following task as a goal for ${root}. Please have the responsible manager draft a proposal.\n\n---\n${body}`);
      if (!window.confirm(tr(`このタスクをディレクターに渡してゴールにします（登録案はチャットで確認します。待機中のタスクはそのまま残ります）。\n\nディレクターにメッセージを送ります（AI を使います）。`, `This hands the task to the director to turn into a goal (you review the proposal in the chat; the pending task stays as it is).\n\nA message will be sent to the director (uses AI).`))) return;
      const result = await rpc.call("director_tell", { projectId, text });
      if (!result.accepted) setError(result.message);
      else setHandedOff(tr("ディレクターに渡しました。登録案は TAKT Director のチャットで確認してください。不要になった待機中のタスクは削除してください。", "Handed to the director. Review the proposal in the TAKT Director chat. Delete the pending task if you no longer need it."));
    });

  const edited = view === "edit" && draft.trim() !== (advice.instruction ?? task.original.instruction).trim();
  const instructionToApply = view === "edit" ? (draft.trim() === task.original.instruction.trim() ? null : draft) : view === "proposed" ? advice.instruction : null;

  return (
    <div className="rounded-md border border-border p-3" aria-label={tr(`${task.name} の推奨`, `Recommendation for ${task.name}`)}>
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <span className="min-w-0 truncate text-sm font-medium">{summary || task.name}</span>
        <span className="text-xs text-muted-foreground">{task.name}</span>
        {workflowChange ? (
          <span className="ml-auto rounded bg-primary/10 px-1.5 py-0.5 text-xs text-primary">
            {tr("ワークフロー", "Workflow")} {task.original.workflow ?? tr("（既定）", "(default)")} → {workflowChange}
          </span>
        ) : advice.workflow ? (
          <span className="ml-auto text-xs text-muted-foreground">{tr(`ワークフロー ${advice.workflow} のまま`, `Workflow ${advice.workflow} unchanged`)}</span>
        ) : null}
      </div>
      {advice.workflowReason ? <p className="mt-1 text-xs text-muted-foreground">{advice.workflowReason}</p> : null}
      {advice.concerns.length > 0 ? (
        <ul className="mt-2 space-y-1">
          {advice.concerns.map((concern) => (
            <li key={concern} className="flex gap-1.5 text-sm">
              <Icon name="AlertTriangle" className="mt-0.5 size-3.5 shrink-0 text-amber-500" />
              <span>{concern}</span>
            </li>
          ))}
        </ul>
      ) : null}

      <div className="mt-3 flex items-center gap-1 text-xs">
        <button type="button" className={DISCLOSURE_TAP_TARGET_CLASS} aria-expanded={showText} aria-label={tr("指示書の表示", "Show instructions")} onClick={() => setShowText((value) => !value)}>
          <Icon name={showText ? "ChevronDown" : "ChevronRight"} className="size-3.5" />
        </button>
        {advice.instruction ? (
          <ViewTab active={showText && view === "proposed"} onClick={() => { setView("proposed"); setShowText(true); }}>
            {tr("書き直した指示書", "Rewritten instructions")}
          </ViewTab>
        ) : null}
        <ViewTab active={showText && view === "original"} onClick={() => { setView("original"); setShowText(true); }}>
          {tr("今の指示", "Current instructions")}
        </ViewTab>
        <ViewTab active={showText && view === "edit"} onClick={() => { setView("edit"); setShowText(true); }}>
          {tr("編集して適用", "Edit and apply")}
        </ViewTab>
      </div>
      {!showText ? null : view === "edit" ? (
        <Textarea className="mt-2 font-mono text-xs" rows={12} value={draft} onChange={(event) => setDraft(event.target.value)} aria-label={tr("適用する指示", "Instructions to apply")} />
      ) : (
        <div className="mt-2 max-h-72 overflow-auto rounded border border-border bg-muted/30 p-3 text-sm">
          <Markdown content={view === "proposed" && advice.instruction ? advice.instruction : task.original.instruction} />
        </div>
      )}
      {!advice.instruction ? <p className="mt-1 text-xs text-muted-foreground">{tr("指示はこのままで実行できると判断しました。", "The instructions look fine to run as they are.")}</p> : null}

      {advice.split ? (
        <div className="mt-3 rounded border border-dashed border-border p-2">
          <button type="button" className={SPLIT_TOGGLE_CLASS} aria-expanded={showSplit} onClick={() => setShowSplit((value) => !value)}>
            <Icon name={showSplit ? "ChevronDown" : "ChevronRight"} className="size-3.5" />
            <span className="min-w-0 break-words">
              {tr(`${advice.split.length} 件に分割する提案`, `Proposal to split into ${advice.split.length}`)}
            </span>
          </button>
          {showSplit ? (
            <ol className="mt-2 list-decimal space-y-2 pl-5 text-sm">
              {advice.split.map((part) => (
                <li key={part.instruction}>
                  <span className="font-medium">{part.title || tr("（タイトルなし）", "(No title)")}</span>
                  <p className="whitespace-pre-wrap break-words text-xs text-muted-foreground">{part.instruction}</p>
                </li>
              ))}
            </ol>
          ) : null}
        </div>
      ) : null}

      <div className="mt-3 flex flex-wrap items-center gap-2">
        {instructionToApply || workflowChange ? (
          <Button size="sm" disabled={busy !== null} onClick={() => apply(instructionToApply, workflowChange)}>
            <Icon name="Check" className="size-3.5" />
            {instructionToApply && workflowChange ? tr("指示とワークフローを適用", "Apply instructions and workflow") : instructionToApply ? (edited ? tr("編集した指示を適用", "Apply edited instructions") : tr("指示を適用", "Apply instructions")) : tr("ワークフローを適用", "Apply workflow")}
          </Button>
        ) : null}
        {instructionToApply && workflowChange ? (
          <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => apply(null, workflowChange)}>
            {tr("ワークフローだけ", "Workflow only")}
          </Button>
        ) : null}
        {advice.split ? (
          <Button
            size="sm"
            variant="outline"
            disabled={busy !== null}
            onClick={() => {
              if (window.confirm(tr(`「${summary || task.name}」を ${advice.split!.length} 件のタスクに分けて積み直します。元のタスクは削除されます。`, `Splits "${summary || task.name}" into ${advice.split!.length} tasks and requeues them. The original task will be deleted.`))) split();
            }}
          >
            {tr("分けて積み直す", "Split and requeue")}
          </Button>
        ) : null}
        <Button size="sm" variant="ghost" disabled={busy !== null} onClick={toDirector}>
          {tr("ディレクターに任せる（ゴールにする）", "Leave to the director (make it a goal)")}
        </Button>
        <Button size="sm" variant="ghost" className="ml-auto" disabled={busy !== null} onClick={dismiss}>
          {tr("このままにする", "Keep as is")}
        </Button>
      </div>
      {handedOff ? (
        <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <span>{handedOff}</span>
          <Button size="sm" variant="outline" disabled={chat.isOpening("director")} onClick={() => chat.open("director", projectId)}>
            {chat.isOpening("director") ? <ChatIcon opening /> : null}
            {tr("ディレクターを開く", "Open the director")}
          </Button>
        </div>
      ) : null}
      <ErrorLine error={chat.error} />
      <ErrorLine error={error} />
    </div>
  );
}

function short(text: string): string {
  return text.length > 48 ? `${text.slice(0, 47)}…` : text;
}

function ViewTab({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" onClick={onClick} aria-pressed={active} className={cn("rounded px-2 py-0.5", active ? "bg-muted font-medium" : "text-muted-foreground hover:text-foreground")}>
      {children}
    </button>
  );
}

// ---------------------------------------------------------------------------
// Before takt run

export interface RunGuard {
  unreviewed: number;
  open: number;
  running: boolean;
  onOptimize: () => void;
}

export function runGuardFor(advisor: Advisor, onOptimize: () => void): RunGuard | undefined {
  if (!advisor.state) return undefined;
  return { unreviewed: advisor.state.unreviewed.length, open: advisor.open.length, running: advisor.state.running, onOptimize };
}

export function RunGuardPrompt({ guard, onRun, onCancel }: { guard: RunGuard; onRun: () => void; onCancel: () => void }) {
  const parts = [
    guard.running ? tr("マネージャーが見直し中です。", "The manager is reviewing.") : null,
    guard.unreviewed > 0 ? tr(`見直していないタスクが ${guard.unreviewed} 件あります。`, `${guard.unreviewed} ${guard.unreviewed === 1 ? "task has" : "tasks have"} not been reviewed.`) : null,
    guard.open > 0 ? tr(`適用していない推奨が ${guard.open} 件あります。`, `${guard.open} ${guard.open === 1 ? "recommendation is" : "recommendations are"} not applied.`) : null,
  ].filter(Boolean);
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm" role="alertdialog" aria-label={tr("実行前の確認", "Before running")}>
      <Icon name="Info" className="size-4 shrink-0 text-amber-500" />
      <span className={WRAP_TEXT_CLASS}>{tr("実行の前に: ", "Before running: ")}{parts.join(tr("", " "))}</span>
      {guard.unreviewed > 0 && !guard.running ? (
        <Button
          size="sm"
          onClick={() => {
            guard.onOptimize();
            onCancel();
          }}
        >
          <Icon name="Zap" className="size-3.5" />
          {tr("最適化する", "Optimize")}
        </Button>
      ) : null}
      <Button size="sm" variant="outline" onClick={onRun}>
        {tr("このまま実行", "Run as is")}
      </Button>
      <Button size="sm" variant="ghost" onClick={onCancel}>
        {tr("やめる", "Cancel")}
      </Button>
    </div>
  );
}
