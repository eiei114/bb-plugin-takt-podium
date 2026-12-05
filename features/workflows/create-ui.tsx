// The "作成" view of the Workflows tab: making a workflow.
//
//   AI で作る     TAKT's Workflow Maker from a request, in the background; or
//                 `takt make` in a terminal, to talk it through
//   作ったもの     the .takt/make/ results: steps, reviews, files, installing
//                 them into .takt/ or ~/.takt/, deleting them
//   ひな形        `takt workflow init` (no AI)
import { useCallback, useEffect, useState } from "react";
import { Markdown } from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { EmptyState, ErrorLine, errorText, formatTime, Section, Select, Textarea, useAction, type Rpc } from "../../lib/ui";
import { tr } from "../../lib/i18n";
import { useOpenTerminal } from "../manager/runtime-ui";
import type { CommandOutput, InstallPreview, MakerRun, MakerState } from "./contract";
import { Badge, commandFailed, OutputBlock, ScopeChoice, WorkflowPicker } from "./ui";

/** The same rule as NEW_WORKFLOW_NAME in contract.ts (kept here so the page does not load zod). */
const NEW_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const POLL_MS = 3000;

/** What was typed, kept while the person switches tabs. */
const drafts = new Map<string, { request: string; name: string }>();

const PHASE_LABEL = (): Record<MakerRun["phase"], string> => ({
  planning: tr("準備中", "Preparing"),
  running: tr("作成中", "Making"),
  completed: tr("完了", "Done"),
  failed: tr("失敗", "Failed"),
  stopped: tr("中断", "Stopped"),
  unknown: tr("ページ外で作成", "Made elsewhere"),
});

function PhaseBadge({ phase }: { phase: MakerRun["phase"] }) {
  return <Badge tone={phase === "completed" ? "primary" : phase === "failed" || phase === "stopped" ? "warn" : "muted"}>{PHASE_LABEL()[phase]}</Badge>;
}

function useMakerState(rpc: Rpc, projectId: string, reloadKey: number) {
  const [state, setState] = useState<MakerState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const refresh = useCallback(() => setTick((value) => value + 1), []);
  useEffect(() => {
    let cancelled = false;
    rpc
      .call("maker_state", { projectId })
      .then((next) => {
        if (cancelled) return;
        setState(next);
        setError(null);
      })
      .catch((cause) => {
        if (!cancelled) setError(errorText(cause));
      });
    return () => {
      cancelled = true;
    };
  }, [rpc, projectId, reloadKey, tick]);
  // Follow a run while it goes.
  const running = state?.running ?? false;
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(refresh, POLL_MS);
    return () => clearInterval(timer);
  }, [running, refresh]);
  return { state, error, refresh };
}

// ---------------------------------------------------------------------------
// AI で作る

function MakerForm({ rpc, projectId, state, onStarted }: { rpc: Rpc; projectId: string; state: MakerState | null; onStarted: () => void }) {
  const draft = drafts.get(projectId) ?? { request: "", name: "" };
  const [kind, setKind] = useState<"new" | "existing">("new");
  const [name, setName] = useState(draft.name);
  const [existing, setExisting] = useState("default");
  const [request, setRequest] = useState(draft.request);
  const [notice, setNotice] = useState<{ ok: boolean; message: string } | null>(null);
  const action = useAction();
  const openTerminal = useOpenTerminal(rpc, projectId);

  useEffect(() => {
    drafts.set(projectId, { request, name });
  }, [projectId, request, name]);

  const running = state?.running ?? false;
  const nameError = kind === "new" && name !== "" && !NEW_NAME.test(name) ? tr("英数字で始め、英数字・. _ - だけを使ってください", "Start with a letter or digit, and use only letters, digits, . _ -") : null;
  const ready = !running && request.trim() !== "" && (kind === "existing" ? existing !== "" : name !== "" && nameError === null);

  const start = () =>
    action.run("start", async () => {
      const base = kind === "new" ? { kind: "new" as const, name } : { kind: "existing" as const, name: existing };
      const result = await rpc.call("maker_start", { projectId, base, request });
      setNotice(result);
      if (result.ok) {
        setRequest("");
        onStarted();
      }
    });

  return (
    <div className="rounded-lg border border-border p-3">
      <p className="text-xs text-muted-foreground">
        {tr(
          "やりたいことを書くと、TAKT の Workflow Maker が AI でワークフローを作り、レビューと修正まで進めます。結果は .takt/make/ に置かれ、下の「取り込む」を押すまでほかのワークフローには影響しません。",
          "Describe what you want and TAKT's Workflow Maker drafts a workflow with AI, then reviews and fixes it. The result goes to .takt/make/ and affects nothing else until you install it below.",
        )}
      </p>
      <div className="mt-3 flex flex-wrap gap-3 text-sm">
        <label className="flex items-center gap-1.5">
          <input type="radio" name="maker-base" checked={kind === "new"} onChange={() => setKind("new")} disabled={running} />
          {tr("新しく作る", "Make a new one")}
        </label>
        <label className="flex items-center gap-1.5">
          <input type="radio" name="maker-base" checked={kind === "existing"} onChange={() => setKind("existing")} disabled={running} />
          {tr("既存のワークフローを元に直す", "Revise an existing one")}
        </label>
      </div>
      <div className="mt-2">
        {kind === "new" ? (
          <div className="max-w-sm">
            <Input value={name} onChange={(event) => setName(event.target.value.trim())} placeholder={tr("ワークフロー名（例: api-review）", "Workflow name (e.g. api-review)")} aria-label={tr("ワークフロー名", "Workflow name")} className="h-8 text-sm" disabled={running} />
            {nameError ? <p className="mt-1 text-xs text-destructive">{nameError}</p> : null}
          </div>
        ) : (
          <div>
            <WorkflowPicker rpc={rpc} projectId={projectId} value={existing} onChange={setExisting} />
            <p className="mt-1 text-xs text-muted-foreground">{tr("元のファイルは変えず、参照しているファイルごとコピーしてから直します。", "The original files stay as they are: it copies them, with everything they reference, and revises the copy.")}</p>
          </div>
        )}
      </div>
      <Textarea
        value={request}
        onChange={(event) => setRequest(event.target.value)}
        rows={5}
        maxLength={12_000}
        disabled={running}
        aria-label={tr("依頼内容", "Request")}
        placeholder={tr(
          "例: PR の差分をセキュリティと性能の観点でレビューし、指摘があれば修正してから再レビューするワークフロー。修正は最大 3 回まで。",
          "e.g. A workflow that reviews a PR diff for security and performance, fixes what it finds and reviews again, at most 3 rounds.",
        )}
        className="mt-3"
      />
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <Button size="sm" disabled={!ready || action.busy !== null} onClick={start}>
          <Icon name="Sparkles" className="size-3.5" />
          {action.busy === "start" ? tr("開始中…", "Starting…") : tr("AI で作る", "Make with AI")}
        </Button>
        <Button size="sm" variant="outline" disabled={action.busy !== null} onClick={() => void action.run("terminal", () => openTerminal("takt make", ["takt", "make"]))}>
          <Icon name="SquareTerminal" className="size-3.5" />
          {tr("ターミナルで対話しながら作る（takt make）", "Talk it through in a terminal (takt make)")}
        </Button>
      </div>
      <p className="mt-1 text-xs text-muted-foreground">{tr("作成・レビュー・修正を順に回すので、数分〜十数分かかり、その分の AI 利用量を使います。", "It runs create, review and fix in turn: a few to a dozen or so minutes, and the AI usage that takes.")}</p>
      {notice ? <p className={cn("mt-2 text-xs", notice.ok ? "text-primary" : "text-amber-600 dark:text-amber-400")}>{notice.message}</p> : null}
      <ErrorLine error={action.error} />
    </div>
  );
}

function CurrentRun({ rpc, projectId, state, onChanged }: { rpc: Rpc; projectId: string; state: MakerState; onChanged: () => void }) {
  const action = useAction();
  const run = state.current;
  if (!run || (!state.running && run.phase !== "failed")) return null;
  const stop = () =>
    action.run("stop", async () => {
      await rpc.call("maker_stop", { projectId });
      onChanged();
    });
  return (
    <div role="status" className={cn("mt-3 rounded-lg border px-3 py-2", run.phase === "failed" ? "border-destructive/40" : "border-primary/40 bg-primary/5")}>
      <div className="flex flex-wrap items-center gap-2">
        {state.running ? <Icon name="Loader" className="size-4 animate-spin text-primary" /> : <Icon name="CircleX" className="size-4 text-destructive" />}
        <span className="min-w-0 flex-1 truncate text-sm font-medium">
          {run.workflowName ?? run.base ?? tr("ワークフロー", "Workflow")}
          {run.step ? <span className="ml-2 font-normal text-muted-foreground">{tr(`ステップ: ${run.step}`, `Step: ${run.step}`)}{run.iteration !== null ? `（${run.iteration}${run.maxSteps !== null ? ` / ${run.maxSteps}` : ""}）` : ""}</span> : null}
        </span>
        <PhaseBadge phase={state.running ? run.phase : "failed"} />
        {state.running ? (
          <Button size="sm" variant="outline" disabled={action.busy !== null} onClick={stop}>
            {tr("止める", "Stop")}
          </Button>
        ) : null}
      </div>
      {run.error ? <p className="mt-1 break-words text-xs text-destructive">{run.error}</p> : null}
      {run.notes.length > 0 ? (
        <ul className="mt-1 space-y-0.5 text-[11px] text-muted-foreground">
          {run.notes.slice(-5).map((note, index) => (
            <li key={`${index}-${note}`} className="break-words">
              {note}
            </li>
          ))}
        </ul>
      ) : null}
      {state.log.length > 0 ? <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap break-words rounded bg-muted p-2 text-[11px]">{state.log.join("\n")}</pre> : null}
      <ErrorLine error={action.error} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// 作ったもの

type Panel = { id: string; kind: "files" | "reports" | "install" | "delete" };

function Viewer({ title, content, markdown, onClose }: { title: string; content: string; markdown: boolean; onClose: () => void }) {
  return (
    <div className="mt-2 rounded-lg border border-border px-3 py-2">
      <div className="mb-1 flex items-center gap-2">
        <Icon name="FileText" className="size-4 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate text-sm font-medium">{title}</span>
        <Button size="sm" variant="ghost" onClick={onClose}>
          {tr("閉じる", "Close")}
        </Button>
      </div>
      {markdown ? (
        <div className="max-h-[60vh] overflow-auto text-sm">
          <Markdown content={content} />
        </div>
      ) : (
        <pre className="max-h-[60vh] overflow-auto whitespace-pre-wrap break-words rounded bg-muted p-2 text-[11px] leading-relaxed">{content}</pre>
      )}
    </div>
  );
}

const STATUS_LABEL = (): Record<InstallPreview["files"][number]["status"], string> => ({
  new: tr("追加", "New"),
  same: tr("同じ内容", "Same"),
  changed: tr("上書き", "Replaces"),
});

function InstallPanel({ rpc, projectId, run, onDone, onCancel }: { rpc: Rpc; projectId: string; run: MakerRun; onDone: (message: string) => void; onCancel: () => void }) {
  const [global, setGlobal] = useState(false);
  const [preview, setPreview] = useState<InstallPreview | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [overwrite, setOverwrite] = useState(false);
  const action = useAction();
  const id = run.id ?? "";

  useEffect(() => {
    let cancelled = false;
    setPreview(null);
    setOverwrite(false);
    rpc
      .call("maker_install_preview", { projectId, id, global })
      .then((next) => {
        if (!cancelled) {
          setPreview(next);
          setLoadError(null);
        }
      })
      .catch((cause) => {
        if (!cancelled) setLoadError(errorText(cause));
      });
    return () => {
      cancelled = true;
    };
  }, [rpc, projectId, id, global]);

  const changed = preview?.files.filter((file) => file.status === "changed").length ?? 0;
  const writes = preview?.files.filter((file) => file.status !== "same").length ?? 0;
  const shadows = preview?.files.filter((file) => file.shadows !== null && !file.shadows.same) ?? [];
  const copies = preview?.files.filter((file) => file.shadows !== null && file.shadows.same) ?? [];
  const install = () =>
    action.run("install", async () => {
      const result = await rpc.call("maker_install", { projectId, id, global, overwrite });
      if (!result.ok) throw new Error(result.message);
      onDone(result.message);
    });

  return (
    <div role="alertdialog" aria-label={tr("取り込む", "Install")} className="mt-2 rounded-lg border border-amber-500/50 bg-amber-500/5 px-3 py-2">
      <p className="text-sm font-medium">{tr("ワークフローとして使えるように取り込む", "Install it so it can be used")}</p>
      <ScopeChoice global={global} onChange={setGlobal} what="workflows" />
      <p className="mt-1 text-xs text-muted-foreground">
        {global
          ? tr("~/.takt/ に入れると、このコンピューターのすべてのプロジェクトで使えます。", "In ~/.takt/ it is available to every project on this computer.")
          : tr(".takt/ に入れると、このプロジェクトだけで使え、git でチームと共有できます。", "In .takt/ it is available to this project only, and can be shared through git.")}
      </p>
      <ErrorLine error={loadError} />
      {preview === null && loadError === null ? <p className="mt-2 text-xs text-muted-foreground">{tr("確認中…", "Checking…")}</p> : null}
      {preview ? (
        <>
          <p className="mt-2 break-words text-xs text-muted-foreground">{tr("書き込み先: ", "Writes to: ")}{preview.target}</p>
          <ul className="mt-1 max-h-56 space-y-0.5 overflow-auto text-xs">
            {preview.files.map((file) => (
              <li key={file.path} className="flex flex-wrap items-center gap-1.5">
                <Badge tone={file.status === "changed" ? "warn" : file.status === "new" ? "primary" : "muted"}>{STATUS_LABEL()[file.status]}</Badge>
                <span className="break-all font-mono">{file.path}</span>
                {file.shadows && !file.shadows.same ? (
                  <span className="text-amber-600 dark:text-amber-400">
                    {file.shadows.layer === "builtin" ? tr("組み込みの同名ファイルより優先されます", "Takes precedence over the built-in file of the same name") : tr("~/.takt/ の同名ファイルより優先されます", "Takes precedence over ~/.takt/'s file of the same name")}
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
          {shadows.length > 0 ? (
            <p className="mt-2 text-xs text-amber-600 dark:text-amber-400">
              {tr(
                `${shadows.length} 件は下の層にある同名のファセットやワークフローを置き換えるため、それを使うほかのワークフローの動きも変わります。`,
                `${shadows.length} file(s) replace a facet or workflow of the same name in a lower layer, which changes other workflows that use it too.`,
              )}
            </p>
          ) : null}
          {copies.length > 0 ? (
            <p className="mt-2 text-xs text-muted-foreground">
              {tr(
                `${copies.length} 件は組み込みや ~/.takt/ と同じ内容のコピーです（ワークフローが相対パスで参照するため一緒に入れます）。今の動きは変わりませんが、入れた先では TAKT を更新しても元のファイルの更新が反映されなくなります。`,
                `${copies.length} file(s) are copies with the same content as built-in or ~/.takt/ files (installed too, because the workflow refers to them by relative path). Nothing changes now, but there TAKT updates to the originals no longer apply.`,
              )}
            </p>
          ) : null}
          {changed > 0 ? (
            <label className="mt-2 flex items-start gap-1.5 text-xs">
              <input type="checkbox" className="mt-0.5" checked={overwrite} onChange={(event) => setOverwrite(event.target.checked)} />
              {tr(`内容の違う ${changed} 件を上書きする（元のファイルは .bak.<日時> として残します）`, `Replace the ${changed} file(s) with other content (the originals are kept as .bak.<time>)`)}
            </label>
          ) : null}
        </>
      ) : null}
      <ErrorLine error={action.error} />
      <div className="mt-2 flex justify-end gap-2">
        <Button size="sm" variant="ghost" disabled={action.busy !== null} onClick={onCancel}>
          {tr("やめる", "Cancel")}
        </Button>
        <Button size="sm" disabled={preview === null || action.busy !== null || (changed > 0 && !overwrite)} onClick={install}>
          {writes === 0 && preview ? tr("確認して閉じる", "Done") : tr(`${writes} 件を取り込む`, `Install ${writes} file(s)`)}
        </Button>
      </div>
    </div>
  );
}

function RunCard({
  rpc,
  projectId,
  run,
  running,
  panel,
  setPanel,
  onOpenWorkflow,
  onChanged,
}: {
  rpc: Rpc;
  projectId: string;
  run: MakerRun;
  running: boolean;
  panel: Panel | null;
  setPanel: (panel: Panel | null) => void;
  onOpenWorkflow: (identifier: string) => void;
  onChanged: () => void;
}) {
  const action = useAction();
  const [viewer, setViewer] = useState<{ title: string; content: string; markdown: boolean } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const id = run.id ?? "";
  const open = panel?.id === id ? panel.kind : null;
  const busyRun = running && (run.phase === "planning" || run.phase === "running");
  const toggle = (kind: Panel["kind"]) => setPanel(open === kind ? null : { id, kind });
  const read = (file: string, title: string) =>
    action.run(`read:${file}`, async () => {
      const result = await rpc.call("maker_read", { projectId, id, file });
      setViewer({ title, content: result.content, markdown: /\.md$/.test(file) });
    });
  const remove = () =>
    action.run("delete", async () => {
      const result = await rpc.call("maker_delete", { projectId, id });
      if (!result.ok) throw new Error(result.message);
      setPanel(null);
      onChanged();
    });

  return (
    <li className="rounded-lg border border-border px-3 py-2">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="break-all text-sm font-medium">{run.workflowName ?? id}</span>
        <PhaseBadge phase={run.phase} />
        {run.base ? <Badge>{tr(`元: ${run.base}`, `From: ${run.base}`)}</Badge> : null}
        <span className="ml-auto text-[11px] text-muted-foreground">{run.startedAt ? formatTime(run.startedAt) : id}</span>
      </div>
      {run.request ? <p className="mt-1 line-clamp-2 whitespace-pre-wrap break-words text-xs text-muted-foreground">{run.request}</p> : null}
      {run.error && run.phase !== "completed" ? <p className="mt-1 break-words text-xs text-destructive">{run.error}</p> : null}
      <div className="mt-2 flex flex-wrap gap-1">
        <Button size="sm" variant="outline" disabled={!run.rootWorkflowPath} onClick={() => run.rootWorkflowPath && onOpenWorkflow(run.rootWorkflowPath)}>
          <Icon name="Workflow" className="size-3.5" />
          {tr("ステップを見る", "View steps")}
        </Button>
        <Button size="sm" variant={open === "reports" ? "default" : "outline"} disabled={run.reports.length === 0} onClick={() => toggle("reports")}>
          {tr(`レビュー結果（${run.reports.length}）`, `Reviews (${run.reports.length})`)}
        </Button>
        <Button size="sm" variant={open === "files" ? "default" : "outline"} disabled={run.files.length === 0} onClick={() => toggle("files")}>
          {tr(`ファイル（${run.files.length}）`, `Files (${run.files.length})`)}
        </Button>
        <Button size="sm" variant={open === "install" ? "default" : "outline"} disabled={busyRun || run.files.length === 0} onClick={() => toggle("install")}>
          <Icon name="Download" className="size-3.5" />
          {tr("取り込む", "Install")}
        </Button>
        <Button size="sm" variant="ghost" disabled={busyRun} onClick={() => toggle("delete")} aria-label={tr("削除", "Delete")}>
          <Icon name="Trash2" className="size-3.5" />
        </Button>
      </div>
      {open === "reports" || open === "files" ? (
        <ul className="mt-2 space-y-0.5 text-xs">
          {(open === "reports" ? run.reports.map((report) => ({ file: `report/${report.name}`, label: report.name })) : run.files.map((file) => ({ file, label: file }))).map((entry) => (
            <li key={entry.file}>
              <button type="button" className="break-all text-left font-mono text-primary hover:underline" onClick={() => void read(entry.file, entry.label)}>
                {entry.label}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {open === "install" ? (
        <InstallPanel
          rpc={rpc}
          projectId={projectId}
          run={run}
          onCancel={() => setPanel(null)}
          onDone={(message) => {
            setNotice(message);
            setPanel(null);
            onChanged();
          }}
        />
      ) : null}
      {open === "delete" ? (
        <div role="alertdialog" aria-label={tr("削除", "Delete")} className="mt-2 rounded-lg border border-destructive/40 px-3 py-2">
          <p className="text-sm">{tr(`.takt/make/${id} を削除します。取り込んだ分（.takt/ や ~/.takt/）はそのまま残ります。`, `Deletes .takt/make/${id}. Anything already installed (.takt/, ~/.takt/) stays.`)}</p>
          <div className="mt-2 flex justify-end gap-2">
            <Button size="sm" variant="ghost" disabled={action.busy !== null} onClick={() => setPanel(null)}>
              {tr("やめる", "Cancel")}
            </Button>
            <Button size="sm" variant="destructive" disabled={action.busy !== null} onClick={remove}>
              {tr("削除する", "Delete")}
            </Button>
          </div>
        </div>
      ) : null}
      {notice ? <p className="mt-2 text-xs text-primary">{notice}</p> : null}
      <ErrorLine error={action.error} />
      {viewer ? <Viewer {...viewer} onClose={() => setViewer(null)} /> : null}
    </li>
  );
}

// ---------------------------------------------------------------------------
// ひな形

function InitForm({ rpc, projectId, onChanged, onOpenWorkflow }: { rpc: Rpc; projectId: string; onChanged: () => void; onOpenWorkflow: (identifier: string) => void }) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [steps, setSteps] = useState("2");
  const [template, setTemplate] = useState<"minimal" | "faceted">("faceted");
  const [global, setGlobal] = useState(false);
  const [result, setResult] = useState<(CommandOutput & { path: string | null }) | null>(null);
  const action = useAction();
  const count = Number(steps);
  const nameError = name !== "" && !NEW_NAME.test(name) ? tr("英数字で始め、英数字・. _ - だけを使ってください", "Start with a letter or digit, and use only letters, digits, . _ -") : null;
  const ready = name !== "" && nameError === null && Number.isInteger(count) && count >= 1 && count <= 20;
  const create = () =>
    action.run("init", async () => {
      const output = await rpc.call("workflow_init", { projectId, name, description, steps: count, template, global });
      setResult(output);
      if (!commandFailed(output)) onChanged();
    });

  return (
    <div className="rounded-lg border border-border p-3">
      <p className="text-xs text-muted-foreground">{tr("AI を使わず、空のステップが並んだひな形を作ります。中身は自分で書きます。", "Makes a scaffold of empty steps without AI, for you to fill in.")}</p>
      <div className="mt-2 grid gap-2 sm:grid-cols-2">
        <div>
          <Input value={name} onChange={(event) => setName(event.target.value.trim())} placeholder={tr("ワークフロー名", "Workflow name")} aria-label={tr("ワークフロー名", "Workflow name")} className="h-8 text-sm" />
          {nameError ? <p className="mt-1 text-xs text-destructive">{nameError}</p> : null}
        </div>
        <Input value={description} onChange={(event) => setDescription(event.target.value)} maxLength={500} placeholder={tr("説明（任意）", "Description (optional)")} aria-label={tr("説明", "Description")} className="h-8 text-sm" />
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
        <label className="flex items-center gap-1.5">
          {tr("ステップ数", "Steps")}
          <Input type="number" min={1} max={20} value={steps} onChange={(event) => setSteps(event.target.value)} aria-label={tr("ステップ数", "Steps")} className="h-8 w-16 text-sm" />
        </label>
        <Select
          value={template}
          onChange={(value) => setTemplate(value === "minimal" ? "minimal" : "faceted")}
          label={tr("テンプレート", "Template")}
          options={[
            { value: "faceted", label: tr("faceted（ペルソナ・指示を別ファイルに分ける）", "faceted (personas and instructions in their own files)") },
            { value: "minimal", label: tr("minimal（1 ファイルにまとめる）", "minimal (one file)") },
          ]}
        />
      </div>
      <ScopeChoice global={global} onChange={setGlobal} what="workflows" />
      <div className="mt-2 flex justify-end">
        <Button size="sm" disabled={!ready || action.busy !== null} onClick={create}>
          {action.busy === "init" ? tr("作成中…", "Creating…") : tr("ひな形を作る", "Create scaffold")}
        </Button>
      </div>
      <ErrorLine error={action.error} />
      {result ? (
        <>
          <OutputBlock title={tr("takt workflow init", "takt workflow init")} result={result} onClose={() => setResult(null)} />
          {result.path && !commandFailed(result) ? (
            <div className="mt-2 flex justify-end">
              <Button size="sm" variant="outline" onClick={() => result.path && onOpenWorkflow(result.path)}>
                <Icon name="Workflow" className="size-3.5" />
                {tr("作ったワークフローを開く", "Open the new workflow")}
              </Button>
            </div>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// The view

export function CreateView({ rpc, projectId, reloadKey, onChanged, onOpenWorkflow }: { rpc: Rpc; projectId: string; reloadKey: number; onChanged: () => void; onOpenWorkflow: (identifier: string) => void }) {
  const { state, error, refresh } = useMakerState(rpc, projectId, reloadKey);
  const [panel, setPanel] = useState<Panel | null>(null);
  const wasRunning = state?.running ?? false;
  // When a run ends, its result appears in the list: reload the workflow list too.
  const [seenRunning, setSeenRunning] = useState(false);
  useEffect(() => {
    if (wasRunning) setSeenRunning(true);
    else if (seenRunning) {
      setSeenRunning(false);
      onChanged();
    }
  }, [wasRunning, seenRunning, onChanged]);

  return (
    <div>
      <Section title={tr("AI で作る（Workflow Maker）", "Make with AI (Workflow Maker)")}>
        <MakerForm rpc={rpc} projectId={projectId} state={state} onStarted={refresh} />
        {state ? <CurrentRun rpc={rpc} projectId={projectId} state={state} onChanged={refresh} /> : null}
      </Section>
      <Section
        title={tr("作ったワークフロー（.takt/make/）", "Made workflows (.takt/make/)")}
        actions={
          <Button size="sm" variant="ghost" aria-label={tr("再読み込み", "Reload")} onClick={refresh}>
            <Icon name="ArrowReloadHorizontal" className="size-3.5" />
          </Button>
        }
      >
        <ErrorLine error={error} />
        {state === null && error === null ? (
          <EmptyState>{tr("読み込み中…", "Loading…")}</EmptyState>
        ) : !state || state.runs.length === 0 ? (
          <EmptyState>{tr("まだありません。上で依頼すると、ここに並びます。", "Nothing yet. Make one above and it shows up here.")}</EmptyState>
        ) : (
          <ul className="space-y-2">
            {state.runs.map((run) => (
              <RunCard key={run.id ?? run.artifactRoot ?? ""} rpc={rpc} projectId={projectId} run={run} running={state.running} panel={panel} setPanel={setPanel} onOpenWorkflow={onOpenWorkflow} onChanged={onChanged} />
            ))}
          </ul>
        )}
      </Section>
      <Section title={tr("ひな形から作る（takt workflow init）", "Start from a scaffold (takt workflow init)")}>
        <InitForm rpc={rpc} projectId={projectId} onChanged={onChanged} onOpenWorkflow={onOpenWorkflow} />
      </Section>
    </div>
  );
}
