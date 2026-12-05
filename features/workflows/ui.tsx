// The Workflows tab (workflows, making them, facets, repertoire) and the workflow picker
// used by the new-task form.
/* eslint-disable @typescript-eslint/no-unused-vars */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Markdown } from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { callAllPages, EmptyState, ErrorLine, errorText, revealOnPhone, Section, Select, str, useAction, type Json, type Rpc } from "../../lib/ui";
import type {
  CommandOutput,
  FacetEntry,
  FacetType,
  RepertoirePackage,
  WorkflowDetail,
  WorkflowSourceName,
  WorkflowStep,
  WorkflowSummary,
} from "./contract";
import { tr } from "../../lib/i18n";
import { CreateView } from "./create-ui";

// ---------------------------------------------------------------------------
// Labels

const FACET_TYPES: readonly FacetType[] = ["personas", "policies", "knowledge", "instructions", "output-contracts"];

const SOURCE_LABEL = (): Record<WorkflowSourceName, string> => ({
  builtin: tr("組み込み", "Built-in"),
  user: tr("ユーザー", "User"),
  project: tr("プロジェクト", "Project"),
  repertoire: tr("レパートリー", "Repertoire"),
});
const SOURCE_PLACE = (): Record<WorkflowSourceName, string> => ({
  builtin: tr("TAKT 同梱", "Bundled with TAKT"),
  user: "~/.takt",
  project: tr("プロジェクトの .takt", "Project .takt"),
  repertoire: "~/.takt/repertoire",
});
const KIND_LABEL = (): Record<WorkflowStep["kind"], string> => ({
  normal: tr("通常", "Normal"),
  parallel: tr("並列", "Parallel"),
  "dynamic-parallel": tr("動的並列", "Dynamic parallel"),
  "team-leader": tr("チームリーダー", "Team leader"),
  call: tr("サブワークフロー", "Subworkflow"),
  system: tr("システム", "System"),
});
const FACET_LABEL = (): Record<FacetType, string> => ({
  personas: tr("ペルソナ", "Personas"),
  policies: tr("ポリシー", "Policies"),
  knowledge: tr("ナレッジ", "Knowledge"),
  instructions: tr("指示", "Instructions"),
  "output-contracts": tr("出力契約", "Output contracts"),
});
/** `takt eject` takes the facet type in the singular; the UI only needs the folder name. */
const FACET_DIR: Record<FacetType, string> = {
  personas: "personas",
  policies: "policies",
  knowledge: "knowledge",
  instructions: "instructions",
  "output-contracts": "output-contracts",
};

export function Badge({ children, tone = "muted" }: { children: ReactNode; tone?: "muted" | "primary" | "warn" }) {
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center rounded px-1.5 py-0.5 text-[11px] leading-none",
        tone === "primary" ? "bg-primary/15 text-primary" : tone === "warn" ? "bg-amber-500/15 text-amber-600 dark:text-amber-400" : "bg-muted text-muted-foreground",
      )}
    >
      {children}
    </span>
  );
}

function SourceBadge({ source }: { source: WorkflowSourceName | null }) {
  if (source === null) return null;
  return <Badge tone={source === "builtin" ? "muted" : "primary"}>{SOURCE_LABEL()[source]}</Badge>;
}

function matches(query: string, ...fields: string[]): boolean {
  const q = query.trim().toLowerCase();
  if (q === "") return true;
  return q.split(/\s+/).every((word) => fields.some((field) => field.toLowerCase().includes(word)));
}

function SearchBox({ value, onChange, placeholder, autoFocus }: { value: string; onChange: (value: string) => void; placeholder: string; autoFocus?: boolean }) {
  return (
    <div className="relative">
      <Icon name="Search" className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
      <Input value={value} onChange={(event) => onChange(event.target.value)} placeholder={placeholder} aria-label={placeholder} autoFocus={autoFocus} className="h-8 pl-7 text-sm" />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Data

/** The workflow list. Falls back to takt-mcp's plain list when the richer one is unavailable. */
function useWorkflowIndex(rpc: Rpc, projectId: string, reloadKey: number) {
  const [workflows, setWorkflows] = useState<WorkflowSummary[] | null>(null);
  const [limited, setLimited] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    rpc
      .call("workflows_index", { projectId })
      .then((index) => {
        if (cancelled) return;
        setWorkflows(index.workflows);
        setLimited(index.limited);
        setError(null);
      })
      .catch(async (cause) => {
        try {
          const items = await callAllPages<Json>(rpc, projectId, "takt_list_workflows", "workflows");
          if (cancelled) return;
          setWorkflows(
            items
              .map((item) => ({ name: str(item.name), description: str(item.description), source: null, categories: [], callable: false }))
              .filter((item) => item.name !== ""),
          );
          setLimited(true);
          setError(null);
        } catch {
          if (!cancelled) setError(errorText(cause));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [rpc, projectId, reloadKey]);
  return { workflows, limited, error };
}

// ---------------------------------------------------------------------------
// Workflow picker (used in the new-task form)

/** Workflow chooser used by the new-task form: a compact button that opens a searchable list with descriptions. */
export function WorkflowPicker({ rpc, projectId, value, onChange }: { rpc: Rpc; projectId: string; value: string; onChange: (value: string) => void }) {
  const { workflows } = useWorkflowIndex(rpc, projectId, 0);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      if (root.current && !root.current.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const items = useMemo(() => {
    const list = (workflows ?? []).filter((item) => !item.callable || item.name === value);
    if (!list.some((item) => item.name === "default")) list.unshift({ name: "default", description: "", source: null, categories: [], callable: false });
    return list;
  }, [workflows, value]);
  const shown = items.filter((item) => matches(query, item.name, item.description, item.categories.join(" ")));
  const current = items.find((item) => item.name === value);
  const choose = (name: string) => {
    onChange(name);
    setOpen(false);
    setQuery("");
  };

  return (
    <div ref={root} className="relative min-w-0">
      <button
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={tr("ワークフロー", "Workflows")}
        onClick={() => setOpen((state) => !state)}
        className="flex h-8 max-w-full items-center gap-1.5 rounded-md border border-border bg-background px-2 text-sm"
      >
        <Icon name="Workflow" className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="truncate">{value}</span>
        <Icon name="ChevronDown" className="size-3.5 shrink-0 text-muted-foreground" />
      </button>
      {current && current.description !== "" && !open ? <p className="mt-1 line-clamp-2 max-w-md text-xs text-muted-foreground">{current.description}</p> : null}
      {open ? (
        <div className="absolute left-0 z-30 mt-1 w-[min(26rem,calc(100vw-2rem))] rounded-lg border border-border bg-popover p-2 text-popover-foreground shadow-lg">
          <SearchBox
            value={query}
            onChange={setQuery}
            placeholder={tr("名前・説明で検索", "Search by name or description")}
            autoFocus
          />
          <ul role="listbox" aria-label={tr("ワークフロー", "Workflows")} className="mt-2 max-h-72 overflow-auto">
            {shown.length === 0 ? <li className="px-2 py-3 text-center text-xs text-muted-foreground">{tr("見つかりません", "Not found")}</li> : null}
            {shown.map((item) => (
              <li key={item.name}>
                <button
                  type="button"
                  role="option"
                  aria-selected={item.name === value}
                  onClick={() => choose(item.name)}
                  className={cn("w-full rounded px-2 py-1.5 text-left hover:bg-muted", item.name === value && "bg-muted")}
                >
                  <span className="flex items-center gap-1.5 text-sm font-medium">
                    {item.name === value ? <Icon name="Check" className="size-3.5 text-primary" /> : null}
                    <span className="truncate">{item.name}</span>
                    <SourceBadge source={item.source} />
                  </span>
                  {item.description !== "" ? <span className="line-clamp-2 block text-xs text-muted-foreground">{item.description}</span> : null}
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Shared pieces

/** Output of a takt command. Failure is judged by the exit code and by "[ERROR]" lines (eject exits 0 on errors). */
export function commandFailed(result: CommandOutput): boolean {
  return result.exitCode !== 0 || /^\[ERROR\]/m.test(result.output);
}

export function OutputBlock({ title, result, onClose }: { title: string; result: CommandOutput; onClose: () => void }) {
  const failed = commandFailed(result);
  return (
    <div className={cn("mt-3 rounded-lg border px-3 py-2", failed ? "border-destructive/40" : "border-border")}>
      <div className="mb-1 flex items-center gap-2">
        <Icon name={failed ? "CircleX" : "CircleCheck"} className={cn("size-4", failed ? "text-destructive" : "text-primary")} />
        <span className="min-w-0 flex-1 truncate text-sm font-medium">{title}</span>
        <Button size="sm" variant="ghost" onClick={onClose}>
          {tr("閉じる", "Close")}
        </Button>
      </div>
      <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words rounded bg-muted p-2 text-[11px] leading-relaxed">{result.output || tr("（出力なし）", "(no output)")}</pre>
    </div>
  );
}

/** `takt prompt` output, one fold per step. */
function PromptOutput({ result, onClose, title }: { result: CommandOutput; onClose: () => void; title: string }) {
  const parts = result.output.split(/\n={60}\nStep (\d+): ([^\n]*)\n={60}\n/);
  const head = parts[0] ?? "";
  const steps: Array<{ number: string; title: string; body: string }> = [];
  for (let index = 1; index + 2 < parts.length; index += 3) steps.push({ number: parts[index] ?? "", title: parts[index + 1] ?? "", body: parts[index + 2] ?? "" });
  const failed = commandFailed(result);
  if (steps.length === 0) return <OutputBlock title={title} result={result} onClose={onClose} />;
  return (
    <div className="mt-3 rounded-lg border border-border px-3 py-2">
      <div className="mb-1 flex items-center gap-2">
        <Icon name="FileText" className="size-4 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate text-sm font-medium">{title}</span>
        <Button size="sm" variant="ghost" onClick={onClose}>
          {tr("閉じる", "Close")}
        </Button>
      </div>
      {failed ? <p className="mb-2 text-xs text-amber-600 dark:text-amber-400">{tr("TAKT がプレビューを途中で打ち切りました。ここまでの内容を表示します。", "TAKT cut the preview short. Showing what was produced so far.")}</p> : null}
      <pre className="mb-2 whitespace-pre-wrap break-words text-[11px] text-muted-foreground">{head.trim()}</pre>
      {steps.map((step) => (
        <details key={`${step.number}-${step.title}`} className="mb-1 rounded border border-border">
          <summary className="cursor-pointer px-2 py-1 text-sm">
            {step.number}. {step.title}
          </summary>
          <pre className="max-h-96 overflow-auto whitespace-pre-wrap break-words border-t border-border bg-muted p-2 text-[11px] leading-relaxed">{step.body.trim()}</pre>
        </details>
      ))}
    </div>
  );
}

/** A confirmation for actions that write files. `where` says exactly where. */
function ConfirmBar({ title, where, children, confirmLabel, busy, onConfirm, onCancel }: { title: string; where: string; children?: ReactNode; confirmLabel: string; busy: boolean; onConfirm: () => void; onCancel: () => void }) {
  return (
    <div role="alertdialog" aria-label={title} className="mt-3 rounded-lg border border-amber-500/50 bg-amber-500/5 px-3 py-2">
      <p className="flex items-center gap-1.5 text-sm font-medium">
        <Icon name="AlertTriangle" className="size-4 text-amber-600 dark:text-amber-400" />
        {title}
      </p>
      <p className="mt-1 break-words text-xs text-muted-foreground">{tr("書き込み先: ", "Writes to: ")}{where}</p>
      {children}
      <div className="mt-2 flex justify-end gap-2">
        <Button size="sm" variant="ghost" disabled={busy} onClick={onCancel}>
          {tr("やめる", "Cancel")}
        </Button>
        <Button size="sm" disabled={busy} onClick={onConfirm}>
          {confirmLabel}
        </Button>
      </div>
    </div>
  );
}

export function ScopeChoice({ global, onChange, what }: { global: boolean; onChange: (global: boolean) => void; what: string }) {
  return (
    <div className="mt-2 flex flex-wrap gap-3 text-xs">
      <label className="flex items-center gap-1.5">
        <input type="radio" name={`scope-${what}`} checked={!global} onChange={() => onChange(false)} />
        {tr(`このプロジェクトの .takt/${what}/`, `This project's .takt/${what}/`)}
      </label>
      <label className="flex items-center gap-1.5">
        <input type="radio" name={`scope-${what}`} checked={global} onChange={() => onChange(true)} />
        {tr(`全体（~/.takt/${what}/）`, `Global (~/.takt/${what}/)`)}
      </label>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Workflow detail

function StepCard({ step, index, onOpen, onJump, register }: { step: WorkflowStep; index: number; onOpen: (path: string) => void; onJump: (name: string) => void; register: (name: string, element: HTMLElement | null) => void }) {
  return (
    <li ref={(element) => register(step.name, element)} className="rounded-lg border border-border bg-card px-3 py-2">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-xs text-muted-foreground">{index + 1}</span>
        <span className="text-sm font-medium">{step.name}</span>
        <Badge tone={step.kind === "normal" ? "muted" : "primary"}>{KIND_LABEL()[step.kind]}</Badge>
        {step.persona ? (
          <Badge>
            <Icon name="Bot" className="mr-1 size-3" />
            {step.persona}
          </Badge>
        ) : null}
        {step.kind === "call" && step.call ? (
          step.callPath ? (
            <Button size="sm" variant="ghost" className="h-6 px-1.5 text-xs" onClick={() => onOpen(step.callPath!)}>
              <Icon name="ChevronRight" className="size-3" />
              {tr(`${step.call} を開く`, `Open ${step.call}`)}
            </Button>
          ) : (
            <Badge>{step.call}</Badge>
          )
        ) : null}
      </div>
      {step.description !== "" ? <p className="mt-1 text-xs text-muted-foreground">{step.description}</p> : null}
      {step.notes.length > 0 ? <p className="mt-1 text-[11px] text-muted-foreground">{step.notes.join(tr(" ・ ", " · "))}</p> : null}
      {step.children.length > 0 ? (
        <ul className="mt-2 space-y-1 border-l border-border pl-3">
          {step.children.map((child) => (
            <li key={child.name} className="text-xs">
              <span className="font-medium">{child.name}</span>
              {child.persona ? <Badge>{child.persona}</Badge> : null}
              {child.description !== "" ? <span className="ml-1.5 text-muted-foreground">{child.description}</span> : null}
              {child.rules.length > 0 ? <span className="ml-1.5 text-muted-foreground">{tr("（", " (")}{child.rules.map((rule) => rule.condition).join(" / ")}{tr("）", ")")}</span> : null}
            </li>
          ))}
        </ul>
      ) : null}
      {step.rules.length > 0 ? (
        <ul className="mt-2 space-y-0.5">
          {step.rules.map((rule, ruleIndex) => (
            <li key={`${rule.condition}-${ruleIndex}`} className="flex flex-wrap items-baseline gap-1.5 text-xs">
              <span className="break-words">{rule.condition}</span>
              <span className="text-muted-foreground">→</span>
              {rule.next === "COMPLETE" || rule.next === "ABORT" ? (
                <Badge tone={rule.next === "COMPLETE" ? "primary" : "warn"}>{rule.next}</Badge>
              ) : (
                <button type="button" className="rounded bg-muted px-1.5 py-0.5 text-[11px] hover:bg-muted/70" onClick={() => onJump(rule.next)}>
                  {rule.next}
                </button>
              )}
            </li>
          ))}
        </ul>
      ) : null}
    </li>
  );
}

type CheckKind = "doctor" | "inspect" | "prompt";
const CHECK_TITLE = (): Record<CheckKind, string> => ({ doctor: tr("検証（takt workflow doctor）", "Validation (takt workflow doctor)"), inspect: tr("解決元（takt workflow inspect）", "Resolved from (takt workflow inspect)"), prompt: tr("プロンプトのプレビュー（takt prompt）", "Prompt preview (takt prompt)") });

function WorkflowDetailView({
  rpc,
  projectId,
  identifier,
  depth,
  reloadKey,
  onBack,
  onOpen,
  onChanged,
  onCreateTask,
}: {
  rpc: Rpc;
  projectId: string;
  identifier: string;
  depth: number;
  reloadKey: number;
  onBack: () => void;
  onOpen: (identifier: string) => void;
  onChanged: () => void;
  onCreateTask?: (workflow: string) => void;
}) {
  const [detail, setDetail] = useState<WorkflowDetail | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [check, setCheck] = useState<{ kind: CheckKind; result: CommandOutput } | null>(null);
  const [ejecting, setEjecting] = useState(false);
  const [ejectGlobal, setEjectGlobal] = useState(false);
  const [ejectResult, setEjectResult] = useState<CommandOutput | null>(null);
  const { busy, error, run } = useAction();
  const stepRefs = useRef(new Map<string, HTMLElement>());

  useEffect(() => {
    let cancelled = false;
    setDetail(null);
    setLoadError(null);
    setCheck(null);
    setEjecting(false);
    setEjectResult(null);
    rpc.call("workflow_detail", { projectId, name: identifier }).then(
      (value) => !cancelled && setDetail(value),
      (cause) => !cancelled && setLoadError(errorText(cause)),
    );
    return () => {
      cancelled = true;
    };
  }, [rpc, projectId, identifier, reloadKey]);

  const register = useCallback((name: string, element: HTMLElement | null) => {
    if (element) stepRefs.current.set(name, element);
    else stepRefs.current.delete(name);
  }, []);
  const jump = (name: string) => stepRefs.current.get(name)?.scrollIntoView({ behavior: "smooth", block: "center" });

  // A name, or a file path when a subworkflow was opened from its caller.
  const runCheck = (kind: CheckKind) =>
    run(kind, async () => {
      setCheck({ kind, result: await rpc.call("workflow_check", { projectId, kind, target: identifier }) });
    });
  const eject = () =>
    run("eject", async () => {
      if (!detail) return;
      const result = await rpc.call("workflow_eject", { projectId, name: detail.name, facetType: null, global: ejectGlobal });
      setEjectResult(result);
      setEjecting(false);
      onChanged();
    });

  if (loadError !== null) {
    return (
      <div>
        <Button size="sm" variant="ghost" onClick={onBack}>
          <Icon name="ChevronRight" className="size-3.5 rotate-180" />
          {tr("戻る", "Back")}
        </Button>
        <ErrorLine error={loadError} />
      </div>
    );
  }
  if (detail === null) return <EmptyState>{tr("読み込み中…", "Loading…")}</EmptyState>;

  const canEject = detail.source === "builtin" && !detail.callable;
  // A Workflow Maker result (.takt/make/<id>/) is a draft: TAKT runs it only once it is installed.
  const draft = /[\\/]\.takt[\\/]make[\\/]/.test(detail.path || identifier);
  return (
    <div>
      <div className="flex flex-wrap items-center gap-2">
        {depth > 0 ? (
          <Button size="sm" variant="ghost" onClick={onBack}>
            <Icon name="ChevronRight" className="size-3.5 rotate-180" />
            {tr("戻る", "Back")}
          </Button>
        ) : null}
        <h2 className="min-w-0 break-words text-base font-semibold">{detail.name}</h2>
        <SourceBadge source={detail.source} />
        {detail.callable ? <Badge>{tr("サブワークフロー用", "For subworkflows")}</Badge> : null}
      </div>
      {detail.description !== "" ? <p className="mt-1 text-sm text-muted-foreground">{detail.description}</p> : null}
      <dl className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
        {detail.maxSteps !== null ? <div>{tr("最大ステップ数 ", "Max steps ")}{detail.maxSteps}</div> : null}
        {detail.initialStep ? <div>{tr("最初のステップ ", "Initial step ")}{detail.initialStep}</div> : null}
        <div>{tr(`${detail.steps.length} ステップ`, `${detail.steps.length} step${detail.steps.length === 1 ? "" : "s"}`)}</div>
        {detail.params.length > 0 ? <div>{tr("引数 ", "Params ")}{detail.params.join(", ")}</div> : null}
      </dl>
      {detail.path !== "" ? <p className="mt-1 break-all text-[11px] text-muted-foreground">{detail.path}</p> : null}
      {detail.limited ? <p className="mt-1 text-xs text-amber-600 dark:text-amber-400">{tr("TAKT 内部の情報を読み込めなかったため、ペルソナと最大ステップ数は表示できません。", "Could not read TAKT internals, so personas and max steps cannot be shown.")}</p> : null}

      {draft ? (
        <p className="mt-2 text-xs text-amber-600 dark:text-amber-400">
          {tr("Workflow Maker で作った下書きです（.takt/make/）。使うには「作成」の一覧から取り込んでください。", "A draft made by Workflow Maker (.takt/make/). Install it from the list under Create to use it.")}
        </p>
      ) : null}
      <div className={cn("mt-3 flex flex-wrap gap-2", draft && "hidden")}>
        {onCreateTask && !detail.callable ? (
          <Button size="sm" onClick={() => onCreateTask(detail.name)}>
            <Icon name="Plus" className="size-3.5" />
            {tr("このワークフローでタスクを作成", "Create task with this workflow")}
          </Button>
        ) : null}
        <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => runCheck("doctor")}>
          <Icon name="Check" className="size-3.5" />
          {tr("検証", "Validate")}
        </Button>
        <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => runCheck("inspect")}>
          <Icon name="Info" className="size-3.5" />
          {tr("解決元", "Resolved from")}
        </Button>
        {!detail.callable ? (
          <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => runCheck("prompt")}>
            <Icon name="FileText" className="size-3.5" />
            {tr("プロンプト", "Prompt")}
          </Button>
        ) : null}
        {canEject ? (
          <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => setEjecting(true)}>
            <Icon name="Copy" className="size-3.5" />
            {tr("編集用にコピー", "Copy for editing")}
          </Button>
        ) : null}
        {busy === "doctor" || busy === "inspect" || busy === "prompt" ? <Icon name="Spinner" className="size-4 animate-spin self-center text-muted-foreground" /> : null}
      </div>
      <ErrorLine error={error} />

      {ejecting ? (
        <ConfirmBar
          title={tr(`${detail.name} をコピーします`, `Copy ${detail.name}`)}
          where={ejectGlobal ? tr(`~/.takt/workflows/${detail.name}.yaml（参照するステップ部品も ~/.takt/ 内）`, `~/.takt/workflows/${detail.name}.yaml (referenced step parts also go under ~/.takt/)`) : tr(`このプロジェクトの .takt/workflows/${detail.name}.yaml（参照するステップ部品も .takt/ 内）`, `This project's .takt/workflows/${detail.name}.yaml (referenced step parts also go under .takt/)`)}
          confirmLabel={tr("コピーする", "Copy")}
          busy={busy !== null}
          onConfirm={eject}
          onCancel={() => setEjecting(false)}
        >
          <ScopeChoice global={ejectGlobal} onChange={setEjectGlobal} what="workflows" />
          <p className="mt-1 text-xs text-muted-foreground">{tr("コピー先に同名のファイルがある場合は上書きせず、既存のファイルを使います。コピーしたものは組み込み版より優先されます。", "If a file with the same name already exists at the destination, it is not overwritten and the existing file is used. The copy takes priority over the built-in version.")}</p>
        </ConfirmBar>
      ) : null}
      {ejectResult ? <OutputBlock title={tr("コピーの結果（takt eject）", "Copy result (takt eject)")} result={ejectResult} onClose={() => setEjectResult(null)} /> : null}
      {check?.kind === "prompt" ? (
        <PromptOutput title={CHECK_TITLE().prompt} result={check.result} onClose={() => setCheck(null)} />
      ) : check ? (
        <OutputBlock title={CHECK_TITLE()[check.kind]} result={check.result} onClose={() => setCheck(null)} />
      ) : null}

      <Section title={tr("ステップ", "Steps")}>
        {detail.steps.length === 0 ? (
          <EmptyState>{tr("ステップがありません。", "No steps.")}</EmptyState>
        ) : (
          <ol className="space-y-2">
            {detail.steps.map((step, index) => (
              <StepCard key={step.name} step={step} index={index} onOpen={onOpen} onJump={jump} register={register} />
            ))}
          </ol>
        )}
      </Section>

      {detail.loopMonitors.length > 0 ? (
        <Section title={tr("ループ監視", "Loop monitors")}>
          <ul className="space-y-1 text-xs text-muted-foreground">
            {detail.loopMonitors.map((monitor, index) => (
              <li key={index}>
                {monitor.cycle.join(" → ")}
                {monitor.threshold !== null ? tr(`（${monitor.threshold} 回で判定）`, ` (judged after ${monitor.threshold} loops)`) : ""}
              </li>
            ))}
          </ul>
        </Section>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Workflows view

function WorkflowsView({
  rpc,
  projectId,
  reloadKey,
  onChanged,
  openRequest,
  onCreateTask,
}: {
  rpc: Rpc;
  projectId: string;
  reloadKey: number;
  onChanged: () => void;
  openRequest: { name: string; nonce: number } | null;
  onCreateTask?: (workflow: string) => void;
}) {
  const { workflows, limited, error } = useWorkflowIndex(rpc, projectId, reloadKey);
  const [query, setQuery] = useState("");
  const [source, setSource] = useState("all");
  const [category, setCategory] = useState("all");
  const [showCallable, setShowCallable] = useState(false);
  const [stack, setStack] = useState<string[]>([]);

  useEffect(() => {
    if (openRequest) setStack([openRequest.name]);
  }, [openRequest]);

  const categories = useMemo(() => [...new Set((workflows ?? []).flatMap((item) => item.categories))].sort(), [workflows]);
  const shown = useMemo(
    () =>
      (workflows ?? []).filter(
        (item) =>
          (showCallable || !item.callable) &&
          (source === "all" || item.source === source) &&
          (category === "all" || item.categories.includes(category)) &&
          matches(query, item.name, item.description, item.categories.join(" ")),
      ),
    [workflows, query, source, category, showCallable],
  );
  const current = stack[stack.length - 1] ?? null;
  const rootName = stack[0] ?? null;
  const workflowDetailRef = useRef<HTMLDivElement | null>(null);

  return (
    <div className="grid grid-cols-1 gap-4 md:grid-cols-[minmax(14rem,20rem)_minmax(0,1fr)]">
      <div className="min-w-0">
        <SearchBox value={query} onChange={setQuery} placeholder={tr("名前・説明で検索", "Search by name or description")} />
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <Select
            value={source}
            onChange={setSource}
            label={tr("ソース", "Source")}
            options={[{ value: "all", label: tr("すべてのソース", "All sources") }, ...(Object.keys(SOURCE_LABEL()) as WorkflowSourceName[]).map((name) => ({ value: name, label: `${SOURCE_LABEL()[name]}（${SOURCE_PLACE()[name]}）` }))]}
          />
          {categories.length > 0 ? (
            <Select value={category} onChange={setCategory} label={tr("カテゴリ", "Category")} options={[{ value: "all", label: tr("すべてのカテゴリ", "All categories") }, ...categories.map((name) => ({ value: name, label: name }))]} />
          ) : null}
        </div>
        <label className="mt-2 flex items-center gap-1.5 text-xs text-muted-foreground">
          <input type="checkbox" checked={showCallable} onChange={(event) => setShowCallable(event.target.checked)} />
          {tr("サブワークフロー用も表示", "Show subworkflows too")}
        </label>
        {limited && workflows ? <p className="mt-2 text-xs text-amber-600 dark:text-amber-400">{tr("TAKT 内部の情報を読み込めなかったため、ソースとカテゴリは使えません。", "Could not read TAKT internals, so source and category are unavailable.")}</p> : null}
        <ErrorLine error={error} />
        <div className="mt-2">
          {workflows === null && error === null ? (
            <EmptyState>{tr("読み込み中…", "Loading…")}</EmptyState>
          ) : shown.length === 0 ? (
            <EmptyState>{tr("該当するワークフローがありません。", "No matching workflows.")}</EmptyState>
          ) : (
            <ul className="max-h-[70vh] space-y-1 overflow-auto max-md:max-h-[50vh]">
              {shown.map((item) => (
                <li key={item.name}>
                  <button
                    type="button"
                    onClick={() => {
                      setStack([item.name]);
                      revealOnPhone(workflowDetailRef.current);
                    }}
                    className={cn("w-full rounded-lg border border-border px-3 py-2 text-left hover:bg-muted", rootName === item.name && "bg-muted")}
                  >
                    <span className="flex flex-wrap items-center gap-1.5 text-sm font-medium">
                      <span className="break-all">{item.name}</span>
                      <SourceBadge source={item.source} />
                    </span>
                    {item.description !== "" ? <span className="line-clamp-2 block text-xs text-muted-foreground">{item.description}</span> : null}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
      <div ref={workflowDetailRef} className="min-w-0 scroll-mt-2">
        {current === null ? (
          <EmptyState>{tr("ワークフローを選ぶと、ステップの流れを確認できます。", "Select a workflow to see its step flow.")}</EmptyState>
        ) : (
          <WorkflowDetailView
            key={current}
            rpc={rpc}
            projectId={projectId}
            identifier={current}
            depth={stack.length - 1}
            reloadKey={reloadKey}
            onBack={() => setStack((items) => items.slice(0, -1))}
            onOpen={(identifier) => setStack((items) => [...items, identifier])}
            onChanged={onChanged}
            onCreateTask={onCreateTask}
          />
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Facets view

function FacetsView({ rpc, projectId, reloadKey, onChanged }: { rpc: Rpc; projectId: string; reloadKey: number; onChanged: () => void }) {
  const [facets, setFacets] = useState<FacetEntry[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [type, setType] = useState<FacetType>("personas");
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<FacetEntry | null>(null);
  const facetDetailRef = useRef<HTMLDivElement | null>(null);
  const [content, setContent] = useState<{ content: string; path: string } | null>(null);
  const [contentError, setContentError] = useState<string | null>(null);
  const [raw, setRaw] = useState(false);
  const [ejecting, setEjecting] = useState(false);
  const [ejectGlobal, setEjectGlobal] = useState(false);
  const [ejectResult, setEjectResult] = useState<CommandOutput | null>(null);
  const { busy, error, run } = useAction();

  useEffect(() => {
    let cancelled = false;
    rpc.call("facets_list", { projectId }).then(
      (value) => {
        if (cancelled) return;
        setFacets(value.facets);
        setLoadError(null);
      },
      (cause) => !cancelled && setLoadError(errorText(cause)),
    );
    return () => {
      cancelled = true;
    };
  }, [rpc, projectId, reloadKey]);

  useEffect(() => {
    setContent(null);
    setContentError(null);
    setEjecting(false);
    setEjectResult(null);
    if (!selected) return;
    let cancelled = false;
    rpc.call("facet_read", { projectId, type: selected.type, name: selected.name, source: selected.source }).then(
      (value) => !cancelled && setContent(value),
      (cause) => !cancelled && setContentError(errorText(cause)),
    );
    return () => {
      cancelled = true;
    };
  }, [rpc, projectId, selected]);

  const counts = useMemo(() => {
    const result: Record<string, number> = {};
    for (const facet of facets ?? []) result[facet.type] = (result[facet.type] ?? 0) + 1;
    return result;
  }, [facets]);
  const shown = (facets ?? []).filter((facet) => facet.type === type && matches(query, facet.name, facet.description));

  const eject = () =>
    run("eject", async () => {
      if (!selected) return;
      setEjectResult(await rpc.call("workflow_eject", { projectId, name: selected.name, facetType: selected.type, global: ejectGlobal }));
      setEjecting(false);
      onChanged();
    });

  return (
    <div>
      <div className="flex flex-wrap gap-1">
        {FACET_TYPES.map((name) => (
          <Button
            key={name}
            size="sm"
            variant={type === name ? "default" : "outline"}
            onClick={() => {
              setType(name);
              setSelected(null);
            }}
          >
            {FACET_LABEL()[name]}
            <span className="text-xs opacity-70">{counts[name] ?? 0}</span>
          </Button>
        ))}
      </div>
      <div className="mt-3 grid grid-cols-1 gap-4 md:grid-cols-[minmax(14rem,20rem)_minmax(0,1fr)]">
        <div className="min-w-0">
          <SearchBox value={query} onChange={setQuery} placeholder={tr("名前・内容の見出しで検索", "Search by name or content heading")} />
          <ErrorLine error={loadError} />
          <div className="mt-2">
            {facets === null && loadError === null ? (
              <EmptyState>{tr("読み込み中…", "Loading…")}</EmptyState>
            ) : shown.length === 0 ? (
              <EmptyState>{tr("該当するファセットがありません。", "No matching facets.")}</EmptyState>
            ) : (
              <ul className="max-h-[70vh] space-y-1 overflow-auto max-md:max-h-[50vh]">
                {shown.map((facet) => {
                  const active = selected?.type === facet.type && selected.name === facet.name && selected.source === facet.source;
                  return (
                    <li key={`${facet.source}:${facet.name}`}>
                      <button type="button" onClick={() => { setSelected(facet); revealOnPhone(facetDetailRef.current); }} className={cn("w-full rounded-lg border border-border px-3 py-1.5 text-left hover:bg-muted", active && "bg-muted")}>
                        <span className="flex flex-wrap items-center gap-1.5 text-sm font-medium">
                          <span className="break-all">{facet.name}</span>
                          <SourceBadge source={facet.source} />
                          {facet.overriddenBy ? <Badge tone="warn">{tr(`${SOURCE_LABEL()[facet.overriddenBy]}版が優先`, `${SOURCE_LABEL()[facet.overriddenBy]} version takes priority`)}</Badge> : null}
                        </span>
                        {facet.description !== "" ? <span className="line-clamp-1 block text-xs text-muted-foreground">{facet.description}</span> : null}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
        <div ref={facetDetailRef} className="min-w-0 scroll-mt-2">
          {selected === null ? (
            <EmptyState>{tr("ファセットを選ぶと、内容を確認できます。", "Select a facet to see its content.")}</EmptyState>
          ) : (
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="min-w-0 break-all text-base font-semibold">{selected.name}</h2>
                <SourceBadge source={selected.source} />
                <Badge>{FACET_LABEL()[selected.type]}</Badge>
              </div>
              {content ? <p className="mt-1 break-all text-[11px] text-muted-foreground">{content.path}</p> : null}
              <div className="mt-2 flex flex-wrap gap-2">
                <Button size="sm" variant="outline" onClick={() => setRaw((value) => !value)}>
                  <Icon name={raw ? "Eye" : "Code"} className="size-3.5" />
                  {raw ? tr("整形して表示", "Show formatted") : tr("そのまま表示", "Show raw")}
                </Button>
                {selected.source === "builtin" ? (
                  <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => setEjecting(true)}>
                    <Icon name="Copy" className="size-3.5" />
                    {tr("編集用にコピー", "Copy for editing")}
                  </Button>
                ) : null}
              </div>
              <ErrorLine error={error} />
              {ejecting ? (
                <ConfirmBar
                  title={tr(`${selected.name} をコピーします`, `Copy ${selected.name}`)}
                  where={ejectGlobal ? `~/.takt/facets/${FACET_DIR[selected.type]}/${selected.name}.md` : tr(`このプロジェクトの .takt/facets/${FACET_DIR[selected.type]}/${selected.name}.md`, `This project's .takt/facets/${FACET_DIR[selected.type]}/${selected.name}.md`)}
                  confirmLabel={tr("コピーする", "Copy")}
                  busy={busy !== null}
                  onConfirm={eject}
                  onCancel={() => setEjecting(false)}
                >
                  <ScopeChoice global={ejectGlobal} onChange={setEjectGlobal} what={`facets/${FACET_DIR[selected.type]}`} />
                  <p className="mt-1 text-xs text-muted-foreground">{tr("同名のファイルがある場合は上書きしません。コピーしたものは組み込み版より優先されます。", "An existing file with the same name is not overwritten. The copy takes priority over the built-in version.")}</p>
                </ConfirmBar>
              ) : null}
              {ejectResult ? <OutputBlock title={tr("コピーの結果（takt eject）", "Copy result (takt eject)")} result={ejectResult} onClose={() => setEjectResult(null)} /> : null}
              <ErrorLine error={contentError} />
              <div className="mt-3 rounded-lg border border-border px-3 py-2">
                {content === null && contentError === null ? (
                  <p className="text-sm text-muted-foreground">{tr("読み込み中…", "Loading…")}</p>
                ) : content ? (
                  raw ? (
                    <pre className="max-h-[60vh] overflow-auto whitespace-pre-wrap break-words text-[12px]">{content.content}</pre>
                  ) : (
                    <div className="max-h-[60vh] overflow-auto">
                      <Markdown content={content.content || tr("（空）", "(empty)")} />
                    </div>
                  )
                ) : null}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Repertoire view

function RepertoireView({ rpc, projectId, reloadKey, onChanged, onOpenWorkflow }: { rpc: Rpc; projectId: string; reloadKey: number; onChanged: () => void; onOpenWorkflow: (name: string) => void }) {
  const [packages, setPackages] = useState<RepertoirePackage[] | null>(null);
  const [directory, setDirectory] = useState("");
  const [loadError, setLoadError] = useState<string | null>(null);
  const [spec, setSpec] = useState("");
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);
  const [result, setResult] = useState<{ title: string; output: CommandOutput } | null>(null);
  const { busy, error, run } = useAction();

  const loadSeq = useRef(0);
  const load = useCallback(() => {
    const seq = ++loadSeq.current;
    rpc.call("repertoire_list", { projectId }).then(
      (value) => {
        if (seq !== loadSeq.current) return;
        setPackages(value.packages);
        setDirectory(value.directory);
        setLoadError(null);
      },
      (cause) => seq === loadSeq.current && setLoadError(errorText(cause)),
    );
  }, [rpc, projectId]);
  useEffect(() => {
    load();
    return () => {
      loadSeq.current++;
    };
  }, [load, reloadKey]);

  const normalized = spec.trim().replace(/^(?:https?:\/\/github\.com\/)/, "github:");
  const specText = normalized.startsWith("github:") ? normalized : normalized === "" ? "" : `github:${normalized}`;
  const validSpec = /^github:[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._-]*(@[A-Za-z0-9._/-]+)?$/.test(specText);

  const add = () =>
    run("add", async () => {
      const output = await rpc.call("repertoire_add", { projectId, spec: specText });
      setResult({ title: tr(`${specText} を追加（takt repertoire add）`, `Added ${specText} (takt repertoire add)`), output });
      setAdding(false);
      if (!commandFailed(output)) setSpec("");
      load();
      onChanged();
    });
  const remove = (scope: string) =>
    run("remove", async () => {
      const output = await rpc.call("repertoire_remove", { projectId, scope });
      setResult({ title: tr(`${scope} を削除（takt repertoire remove）`, `Removed ${scope} (takt repertoire remove)`), output });
      setRemoving(null);
      load();
      onChanged();
    });

  return (
    <div>
      <p className="text-xs text-muted-foreground">
        {tr(`GitHub のリポジトリで配られているワークフローとファセットのパッケージです。入れると全プロジェクトで使えます（${directory || "~/.takt/repertoire"}）。追加には gh のログインが要ります。`, `Packages of workflows and facets distributed through GitHub repositories. Once installed, they are available in all projects (${directory || "~/.takt/repertoire"}). Adding one requires a gh login.`)}
      </p>
      <form
        className="mt-3 flex flex-wrap items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (validSpec) setAdding(true);
        }}
      >
        <Input value={spec} onChange={(event) => setSpec(event.target.value)} placeholder={tr("github:owner/repo または github:owner/repo@v1.0.0", "github:owner/repo or github:owner/repo@v1.0.0")} aria-label={tr("追加するパッケージ", "Package to add")} className="h-8 min-w-0 flex-1 text-sm" />
        <Button type="submit" size="sm" disabled={!validSpec || busy !== null}>
          <Icon name="Plus" className="size-3.5" />
          {tr("追加", "Add")}
        </Button>
      </form>
      {adding ? (
        <ConfirmBar title={tr(`${specText} をインストールします`, `Install ${specText}`)} where={tr(`${directory || "~/.takt/repertoire"}/@owner/repo/（全プロジェクト共通）`, `${directory || "~/.takt/repertoire"}/@owner/repo/ (shared by all projects)`)} confirmLabel={tr("インストール", "Install")} busy={busy !== null} onConfirm={add} onCancel={() => setAdding(false)}>
          <p className="mt-1 text-xs text-muted-foreground">{tr("GitHub からダウンロードします。同じパッケージがすでにある場合は上書きします。内容を確認してからインストールしてください。", "Downloads from GitHub. If the same package already exists, it is overwritten. Review its contents before installing.")}</p>
        </ConfirmBar>
      ) : null}
      {busy === "add" || busy === "remove" ? (
        <p className="mt-2 flex items-center gap-1.5 text-xs text-muted-foreground">
          <Icon name="Spinner" className="size-3.5 animate-spin" />
          {tr("実行中…", "Running…")}
        </p>
      ) : null}
      <ErrorLine error={error ?? loadError} />
      {result ? <OutputBlock title={result.title} result={result.output} onClose={() => setResult(null)} /> : null}

      <Section title={tr("インストール済みのパッケージ", "Installed packages")}>
        {packages === null && loadError === null ? (
          <EmptyState>{tr("読み込み中…", "Loading…")}</EmptyState>
        ) : packages !== null && packages.length === 0 ? (
          <EmptyState>{tr("パッケージはまだありません。", "No packages yet.")}</EmptyState>
        ) : (
          <ul className="space-y-2">
            {(packages ?? []).map((pkg) => (
              <li key={pkg.scope} className="rounded-lg border border-border bg-card px-3 py-2">
                <div className="flex flex-wrap items-center gap-2">
                  <Icon name="Archive" className="size-4 text-muted-foreground" />
                  <span className="min-w-[min(100%,10rem)] flex-1 break-all text-sm font-medium">{pkg.scope}</span>
                  {pkg.ref !== "" ? <Badge>{pkg.ref}{pkg.commit !== "" ? ` ${pkg.commit}` : ""}</Badge> : null}
                  <Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => setRemoving(pkg.scope)}>
                    <Icon name="Trash2" className="size-3.5" />
                    {tr("削除", "Remove")}
                  </Button>
                </div>
                {pkg.description !== "" ? <p className="mt-1 text-xs text-muted-foreground">{pkg.description}</p> : null}
                {pkg.workflows.length > 0 ? (
                  <div className="mt-2 flex flex-wrap items-center gap-1.5">
                    <span className="text-xs text-muted-foreground">{tr("ワークフロー", "Workflows")}</span>
                    {pkg.workflows.map((name) => (
                      <button key={name} type="button" className="rounded bg-muted px-1.5 py-0.5 text-[11px] hover:bg-muted/70" onClick={() => onOpenWorkflow(name)}>
                        {name.slice(pkg.scope.length + 1)}
                      </button>
                    ))}
                  </div>
                ) : null}
                {pkg.facets.length > 0 ? (
                  <p className="mt-1 text-xs text-muted-foreground">
                    {tr("ファセット ", "Facets ")}{FACET_TYPES.filter((type) => pkg.facets.some((facet) => facet.type === type)).map((type) => `${FACET_LABEL()[type]} ${pkg.facets.filter((facet) => facet.type === type).length}`).join(tr("・", ", "))}
                  </p>
                ) : null}
                {removing === pkg.scope ? (
                  <ConfirmBar
                    title={tr(`${pkg.scope} を削除します`, `Remove ${pkg.scope}`)}
                    where={tr(`${directory || "~/.takt/repertoire"}/${pkg.scope}/ を丸ごと削除します（全プロジェクト共通）`, `Deletes ${directory || "~/.takt/repertoire"}/${pkg.scope}/ entirely (shared by all projects)`)}
                    confirmLabel={tr("削除する", "Remove")}
                    busy={busy !== null}
                    onConfirm={() => remove(pkg.scope)}
                    onCancel={() => setRemoving(null)}
                  >
                    <p className="mt-1 text-xs text-muted-foreground">{tr("このパッケージを使っているワークフローは動かなくなります。", "Workflows that use this package will stop working.")}</p>
                  </ConfirmBar>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </Section>
    </div>
  );
}

// ---------------------------------------------------------------------------
// The tab

type View = "workflows" | "create" | "facets" | "repertoire";
const VIEWS: Array<{ id: View; label: () => string; icon: string }> = [
  { id: "workflows", label: () => tr("ワークフロー", "Workflows"), icon: "Workflow" },
  { id: "create", label: () => tr("作成", "Create"), icon: "Sparkles" },
  { id: "facets", label: () => tr("ファセット", "Facets"), icon: "Layers" },
  { id: "repertoire", label: () => tr("レパートリー", "Repertoire"), icon: "Archive" },
];

/**
 * The "ワークフロー" tab. `onCreateTask`, when given, adds a "このワークフローで
 * タスクを作る" button to a workflow's view; the parent opens its new-task form.
 */
export function WorkflowsTab(props: { rpc: Rpc; projectId: string; refreshKey: number; onCreateTask?: (workflow: string) => void }) {
  const { rpc, projectId, refreshKey, onCreateTask } = props;
  const [view, setView] = useState<View>("workflows");
  const [localKey, setLocalKey] = useState(0);
  const [openRequest, setOpenRequest] = useState<{ name: string; nonce: number } | null>(null);
  const reloadKey = refreshKey * 1000 + localKey;
  const changed = useCallback(() => setLocalKey((value) => value + 1), []);

  return (
    <div>
      <div className="flex flex-wrap gap-1" role="tablist" aria-label={tr("ワークフローの表示", "Workflows view")}>
        {VIEWS.map((item) => (
          <Button key={item.id} role="tab" aria-selected={view === item.id} size="sm" variant={view === item.id ? "default" : "outline"} onClick={() => setView(item.id)}>
            <Icon name={item.icon} className="size-3.5" />
            {item.label()}
          </Button>
        ))}
        <Button size="sm" variant="ghost" aria-label={tr("再読み込み", "Reload")} onClick={changed}>
          <Icon name="ArrowReloadHorizontal" className="size-3.5" />
        </Button>
      </div>
      <div className="mt-3">
        {view === "workflows" ? (
          <WorkflowsView rpc={rpc} projectId={projectId} reloadKey={reloadKey} onChanged={changed} openRequest={openRequest} onCreateTask={onCreateTask} />
        ) : view === "create" ? (
          <CreateView
            rpc={rpc}
            projectId={projectId}
            reloadKey={reloadKey}
            onChanged={changed}
            onOpenWorkflow={(name) => {
              setOpenRequest({ name, nonce: Date.now() });
              setView("workflows");
            }}
          />
        ) : view === "facets" ? (
          <FacetsView rpc={rpc} projectId={projectId} reloadKey={reloadKey} onChanged={changed} />
        ) : (
          <RepertoireView
            rpc={rpc}
            projectId={projectId}
            reloadKey={reloadKey}
            onChanged={changed}
            onOpenWorkflow={(name) => {
              setOpenRequest({ name, nonce: Date.now() });
              setView("workflows");
            }}
          />
        )}
      </div>
    </div>
  );
}
