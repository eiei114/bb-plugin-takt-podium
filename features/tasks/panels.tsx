// Panels opened from the task detail: requeue, instruct, edit instruction, diff, PR preview.
import { useEffect, useState } from "react";
import { Markdown } from "@get-bb/plugin-sdk/app";
import { tr } from "../../lib/i18n";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import { ErrorLine, errorText, Textarea, useAction, type Rpc } from "../../lib/ui";
import { AttachmentBar, useAttachments, withAttachments } from "../../lib/attach-ui";
import { WorkflowPicker } from "../workflows/ui";
import type { DiffFile, DiffFiles, PrPreview, RequeueOptions, TaskResult } from "./contract";
import { ConfirmBar, PanelFrame, PatchView } from "./parts";
import type { TaskItem, TaskKindName } from "./types";

/** Start `takt run` after a task is put back in the queue, when asked. Failure here is not fatal. */
async function maybeStartRun(rpc: Rpc, projectId: string, startRun: boolean): Promise<string> {
  if (!startRun) return "";
  try {
    await rpc.call("runner_start", { projectId, mode: "run" });
    return tr("takt run を開始しました。", "Started takt run.");
  } catch (cause) {
    return tr(`takt run を開始できませんでした: ${errorText(cause)}`, `Could not start takt run: ${errorText(cause)}`);
  }
}

function StartRunCheckbox({ checked, onChange }: { checked: boolean; onChange: (value: boolean) => void }) {
  return (
    <label className="flex items-center gap-1.5 text-sm">
      <Checkbox checked={checked} onCheckedChange={(value) => onChange(value === true)} />
      {tr("続けて takt run を開始する", "Then start takt run")}
    </label>
  );
}

// ---------------------------------------------------------------------------
// Requeue a failed task, choosing where it starts again

export function RequeuePanel({
  rpc,
  projectId,
  task,
  onDone,
  onClose,
}: {
  rpc: Rpc;
  projectId: string;
  task: TaskItem;
  onDone: (result: TaskResult) => void;
  onClose: () => void;
}) {
  const [otherWorkflow, setOtherWorkflow] = useState(false);
  const [workflow, setWorkflow] = useState("default");
  const [options, setOptions] = useState<RequeueOptions | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [startRun, setStartRun] = useState(false);
  const action = useAction(`task:${projectId}:${task.name}`);
  // Images and videos for the note go into the task's clone, where the next run works.
  const files = useAttachments(rpc, projectId, task.worktreePath);

  const chosenWorkflow = otherWorkflow ? workflow : undefined;
  useEffect(() => {
    let live = true;
    setOptions(null);
    rpc.call("requeue_options", { projectId, name: task.name, ...(chosenWorkflow ? { workflow: chosenWorkflow } : {}) }).then(
      (result) => {
        if (!live) return;
        setOptions(result);
        setSelected(result.defaultId);
      },
      (cause) => live && action.setError(errorText(cause)),
    );
    return () => {
      live = false;
    };
    // action.setError is stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rpc, projectId, task.name, chosenWorkflow]);

  const submit = () => {
    if (!selected || files.uploading) return;
    const fullNote = withAttachments(note, files.ready);
    void action.run("requeue", async () => {
      const result = await rpc.call("requeue", {
        projectId,
        name: task.name,
        startOptionId: selected,
        ...(chosenWorkflow ? { workflow: chosenWorkflow } : {}),
        ...(fullNote ? { note: fullNote } : {}),
      });
      const started = result.ok ? await maybeStartRun(rpc, projectId, startRun) : "";
      onDone(started ? { ...result, output: [result.output, started].filter(Boolean).join("\n") } : result);
    });
  };

  return (
    <PanelFrame title={tr("失敗したタスクを再投入", "Requeue a failed task")} onClose={onClose}>
      <p className="mb-2 text-xs text-muted-foreground">
        {tr("会話なしで待機に戻します（AI は使いません）。続きから再開するか、選んだ位置からやり直せます。", "Puts it back in the queue without a conversation (no AI is used). Resume where it stopped, or start again from a position you choose.")}
      </p>
      {options === null && action.error === null ? <p className="text-xs text-muted-foreground">{tr("開始位置を調べています…", "Checking start positions…")}</p> : null}
      {options ? (
        <>
          <div className="mb-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
            <span>{tr("ワークフロー", "Workflow")}: {options.workflow}</span>
            {options.failedStep ? <span>{tr("失敗した位置", "Failed at")}: {options.failedStep}</span> : null}
          </div>
          <label className="mb-2 flex flex-wrap items-center gap-2 text-sm">
            <Checkbox checked={otherWorkflow} onCheckedChange={(value) => setOtherWorkflow(value === true)} />
            {tr("別のワークフローで再投入する", "Requeue with a different workflow")}
            {otherWorkflow ? <WorkflowPicker rpc={rpc} projectId={projectId} value={workflow} onChange={setWorkflow} /> : null}
          </label>
          {options.error ? (
            <p role="alert" className="whitespace-pre-wrap break-words text-sm text-destructive">
              {options.error}
            </p>
          ) : (
            <>
              {options.resumeFailureReason ? <p className="mb-2 text-xs text-muted-foreground">{options.resumeFailureReason}</p> : null}
              <ul className="max-h-64 overflow-auto rounded border border-border" role="radiogroup" aria-label={tr("開始位置", "Start position")}>
                {options.options.map((option) =>
                  option.selectable ? (
                    <li key={option.id} className="border-b border-border last:border-b-0">
                      <label className="flex cursor-pointer items-start gap-2 px-2 py-1 hover:bg-muted/50" title={option.path}>
                        <input
                          type="radio"
                          name={`start-${task.name}`}
                          className="mt-0.5"
                          checked={selected === option.id}
                          onChange={() => setSelected(option.id)}
                        />
                        <span className="min-w-0 whitespace-pre font-mono text-[11px]">{option.label}</span>
                        {option.id === options.defaultId ? <span className="ml-auto shrink-0 text-[11px] text-primary">{tr("既定", "Default")}</span> : null}
                      </label>
                    </li>
                  ) : (
                    <li key={option.id} className="whitespace-pre bg-muted/40 px-2 py-0.5 font-mono text-[11px] text-muted-foreground">
                      {option.label}
                    </li>
                  ),
                )}
              </ul>
            </>
          )}
          <div {...files.zone}>
            <Textarea
              className="mt-2"
              rows={2}
              value={note}
              onChange={(event) => setNote(event.target.value)}
              placeholder={tr("追加の指示（任意）。次の実行にメモとして渡されます。画像・動画は貼り付け・ドロップでも添付できます", "Additional instructions (optional). Passed to the next run as a note. You can also attach images and videos by pasting or dropping them.")}
              aria-label={tr("追加の指示", "Additional instructions")}
            />
            <AttachmentBar state={files} />
          </div>
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
            <StartRunCheckbox checked={startRun} onChange={setStartRun} />
            <Button size="sm" disabled={action.busy !== null || selected === null || options.error !== null || files.uploading} onClick={submit}>
              <Icon name="RotateCcw" className="size-3.5" />
              {tr("待機に戻す", "Back to pending")}
            </Button>
          </div>
        </>
      ) : null}
      <ErrorLine error={action.error} />
    </PanelFrame>
  );
}

// ---------------------------------------------------------------------------
// Instruct: queue the task again with an additional instruction

export function InstructPanel({
  rpc,
  projectId,
  task,
  onDone,
  onClose,
  onThink,
}: {
  rpc: Rpc;
  projectId: string;
  task: TaskItem;
  onDone: (result: TaskResult) => void;
  onClose: () => void;
  /** Open a bb thread in the task's worktree to work the instruction out. */
  onThink: () => void;
}) {
  const [text, setText] = useState("");
  const [startRun, setStartRun] = useState(false);
  const action = useAction(`task:${projectId}:${task.name}`);
  // Images and videos go into the task's clone, where the next run works; the instruction names their paths.
  const files = useAttachments(rpc, projectId, task.worktreePath);
  const instruction = withAttachments(text, files.ready);
  const submit = () =>
    action.run("instruct", async () => {
      const result = await rpc.call("instruct", { projectId, name: task.name, kind: task.status as TaskKindName, instruction });
      const started = result.ok ? await maybeStartRun(rpc, projectId, startRun) : "";
      onDone(started ? { ...result, output: [result.output, started].filter(Boolean).join("\n") } : result);
    });
  return (
    <PanelFrame title={tr("追加指示をつけて再実行", "Run again with extra instructions")} onClose={onClose}>
      <p className="mb-2 text-xs text-muted-foreground">
        {tr("同じ作業ツリーの続きとして待機に戻し、ここに書いた指示を次の実行に渡します。この操作では AI を使いません（実行時に使います）。", "Puts it back in the queue as a continuation of the same worktree and passes the instructions you write here to the next run. This action does not use AI (the run does).")}
      </p>
      <div {...files.zone}>
        <Textarea value={text} onChange={(event) => setText(event.target.value)} rows={5} placeholder={tr("追加の指示（例: エラー時のテストも書く）。画像・動画は貼り付け・ドロップでも添付できます", "Additional instructions (e.g. also write tests for the error case). You can also attach images and videos by pasting or dropping them.")} aria-label={tr("追加指示", "Additional instructions")} />
        <AttachmentBar state={files} />
      </div>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
        <StartRunCheckbox checked={startRun} onChange={setStartRun} />
        <div className="flex gap-2">
          <Button size="sm" variant="outline" onClick={onThink}>
            <Icon name="MessageSquare" className="size-3.5" />
            {tr("会話で考える", "Think it through in a thread")}
          </Button>
          <Button size="sm" disabled={action.busy !== null || instruction === "" || files.uploading} onClick={() => void submit()}>
            <Icon name="RotateCcw" className="size-3.5" />
            {tr("待機に戻す", "Back to pending")}
          </Button>
        </div>
      </div>
      <ErrorLine error={action.error} />
    </PanelFrame>
  );
}

// ---------------------------------------------------------------------------
// Edit the instruction of a pending task

export function EditOrderPanel({
  rpc,
  projectId,
  task,
  onDone,
  onClose,
}: {
  rpc: Rpc;
  projectId: string;
  task: TaskItem;
  onDone: (result: TaskResult) => void;
  onClose: () => void;
}) {
  const [text, setText] = useState<string | null>(null);
  const [original, setOriginal] = useState("");
  const [editable, setEditable] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const action = useAction(`task:${projectId}:${task.name}`);
  useEffect(() => {
    rpc.call("order_read", { projectId, name: task.name, kind: task.status as TaskKindName }).then(
      (order) => {
        setText(order.text ?? "");
        setOriginal(order.text ?? "");
        setEditable(order.editable);
        setNote(order.note);
      },
      (cause) => action.setError(errorText(cause)),
    );
    // Load once per opened task.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rpc, projectId, task.name, task.status]);

  const save = () =>
    action.run("save", async () => {
      const result = await rpc.call("order_write", { projectId, name: task.name, text: text ?? "" });
      setConfirming(false);
      onDone(result);
    });

  return (
    <PanelFrame title={tr("指示を編集", "Edit instructions")} onClose={onClose}>
      {text === null && action.error === null ? <p className="text-xs text-muted-foreground">{tr("読み込み中…", "Loading…")}</p> : null}
      {note ? <p className="mb-2 text-xs text-muted-foreground">{note}</p> : null}
      {text !== null ? (
        <>
          <Textarea
            value={text}
            onChange={(event) => setText(event.target.value)}
            rows={10}
            readOnly={!editable}
            className="font-mono text-[12px]"
            aria-label={tr("タスクの指示（order.md）", "Task instructions (order.md)")}
          />
          {editable ? (
            <div className="mt-2 flex justify-end">
              <Button size="sm" disabled={action.busy !== null || text.trim() === "" || text === original} onClick={() => setConfirming(true)}>
                <Icon name="Edit" className="size-3.5" />
                {tr("保存", "Save")}
              </Button>
            </div>
          ) : null}
          {confirming ? (
            <ConfirmBar
              message={tr("order.md を上書きします。元には戻せません。保存しますか？", "This will overwrite order.md and cannot be undone. Save?")}
              confirmLabel={tr("上書き保存", "Overwrite and save")}
              busy={action.busy !== null}
              onConfirm={() => void save()}
              onCancel={() => setConfirming(false)}
            />
          ) : null}
        </>
      ) : null}
      <ErrorLine error={action.error} />
    </PanelFrame>
  );
}

// ---------------------------------------------------------------------------
// Diff: file list, then one file's patch on demand

const STATUS_LETTER: Record<string, { readonly label: string; className: string }> = {
  A: { get label() { return tr("追加", "Added"); }, className: "bg-primary/15 text-primary" },
  M: { get label() { return tr("変更", "Modified"); }, className: "bg-muted text-foreground" },
  D: { get label() { return tr("削除", "Deleted"); }, className: "bg-destructive/15 text-destructive" },
  R: { get label() { return tr("改名", "Renamed"); }, className: "bg-muted text-foreground" },
  C: { get label() { return tr("複製", "Copied"); }, className: "bg-muted text-foreground" },
  T: { get label() { return tr("型変更", "Type changed"); }, className: "bg-muted text-foreground" },
  "?": { get label() { return tr("未追跡", "Untracked"); }, className: "bg-primary/10 text-muted-foreground" },
};

function DiffRow({ rpc, projectId, task, file, uncommitted }: { rpc: Rpc; projectId: string; task: TaskItem; file: DiffFile; uncommitted: boolean }) {
  const [open, setOpen] = useState(false);
  const [patch, setPatch] = useState<{ text: string; truncated: boolean } | null>(null);
  const action = useAction();
  const toggle = () => {
    const next = !open;
    setOpen(next);
    if (next && patch === null) {
      void action.run("patch", async () => {
        const result = await rpc.call("diff_file", {
          projectId,
          name: task.name,
          kind: task.status as TaskKindName,
          path: file.path,
          ...(uncommitted ? { uncommitted: true } : {}),
        });
        setPatch({ text: result.patch, truncated: result.truncated });
      });
    }
  };
  const style = STATUS_LETTER[file.status] ?? { label: file.status, className: "bg-muted text-foreground" };
  return (
    <li className="border-b border-border last:border-b-0">
      <button type="button" onClick={toggle} aria-expanded={open} className="flex w-full items-center gap-2 px-2 py-1 text-left text-xs hover:bg-muted/50">
        <Icon name={open ? "ChevronDown" : "ChevronRight"} className="size-3 shrink-0 text-muted-foreground" />
        <span className={cn("shrink-0 rounded px-1 py-0.5 text-[10px]", style.className)}>{style.label}</span>
        <span className="min-w-0 flex-1 truncate font-mono" title={file.path}>
          {file.path}
        </span>
        {file.additions !== null ? <span className="shrink-0 text-primary">+{file.additions}</span> : null}
        {file.deletions !== null ? <span className="shrink-0 text-destructive">-{file.deletions}</span> : null}
      </button>
      {open ? (
        <div className="border-t border-border">
          {action.busy ? <p className="p-2 text-xs text-muted-foreground">{tr("読み込み中…", "Loading…")}</p> : null}
          {patch ? <PatchView patch={patch.text} /> : null}
          {patch?.truncated ? <p className="px-2 pb-2 text-[11px] text-muted-foreground">{tr("長いため途中まで表示しています。", "Too long, so only part of it is shown.")}</p> : null}
          <div className="px-2">
            <ErrorLine error={action.error} />
          </div>
        </div>
      ) : null}
    </li>
  );
}

export function DiffPanel({ rpc, projectId, task, onClose }: { rpc: Rpc; projectId: string; task: TaskItem; onClose: () => void }) {
  const [diff, setDiff] = useState<DiffFiles | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    rpc.call("diff_files", { projectId, name: task.name, kind: task.status as TaskKindName }).then(setDiff, (cause) => setError(errorText(cause)));
  }, [rpc, projectId, task.name, task.status]);
  const additions = diff?.files.reduce((sum, file) => sum + (file.additions ?? 0), 0) ?? 0;
  const deletions = diff?.files.reduce((sum, file) => sum + (file.deletions ?? 0), 0) ?? 0;
  return (
    <PanelFrame title={tr("差分", "Diff")} onClose={onClose}>
      {diff === null && error === null ? <p className="text-xs text-muted-foreground">{tr("読み込み中…", "Loading…")}</p> : null}
      <ErrorLine error={error} />
      {diff ? (
        <>
          <p className="mb-2 text-xs text-muted-foreground">
            {diff.base}...{diff.branch} · {diff.files.length} {diff.files.length === 1 ? "file" : "files"} <span className="text-primary">+{additions}</span> <span className="text-destructive">-{deletions}</span>
            {diff.source === "worktree" ? tr(" · 作業ツリーから取得", " · from the worktree") : ""}
          </p>
          {diff.note ? <p className="text-xs text-muted-foreground">{diff.note}</p> : null}
          {diff.files.length > 0 ? (
            <ul className="overflow-hidden rounded border border-border">
              {diff.files.map((file) => (
                <DiffRow key={file.path} rpc={rpc} projectId={projectId} task={task} file={file} uncommitted={false} />
              ))}
            </ul>
          ) : null}
          {diff.uncommitted.length > 0 ? (
            <>
              <p className="mb-1 mt-3 text-xs font-medium text-muted-foreground">{tr(`作業ツリーの未コミットの変更（${diff.uncommitted.length}）`, `Uncommitted changes in the worktree (${diff.uncommitted.length})`)}</p>
              <ul className="overflow-hidden rounded border border-border">
                {diff.uncommitted.map((file) => (
                  <DiffRow key={`u:${file.path}`} rpc={rpc} projectId={projectId} task={task} file={file} uncommitted />
                ))}
              </ul>
            </>
          ) : null}
        </>
      ) : null}
    </PanelFrame>
  );
}

// ---------------------------------------------------------------------------
// Create PR: preview, then a job commits, pushes and opens it

export function PrPanel({
  rpc,
  projectId,
  task,
  busy,
  onCreate,
  onClose,
}: {
  rpc: Rpc;
  projectId: string;
  task: TaskItem;
  busy: boolean;
  onCreate: () => void;
  onClose: () => void;
}) {
  const [preview, setPreview] = useState<PrPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    rpc.call("pr_preview", { projectId, name: task.name, kind: task.status as TaskKindName }).then(setPreview, (cause) => setError(errorText(cause)));
  }, [rpc, projectId, task.name, task.status]);
  return (
    <PanelFrame title={tr("PR を作成", "Create PR")} onClose={onClose}>
      {preview === null && error === null ? <p className="text-xs text-muted-foreground">{tr("PR の内容を準備しています…", "Preparing the PR…")}</p> : null}
      <ErrorLine error={error} />
      {preview && !preview.supported ? <p className="text-sm text-muted-foreground">{preview.reason ?? tr("このタスクでは PR を作成できません", "A PR cannot be created for this task")}</p> : null}
      {preview?.supported ? (
        <>
          <p className="text-xs text-muted-foreground">
            {preview.branch} → {preview.base}
            {preview.draft === true ? " · Draft" : ""}
          </p>
          {preview.existingPrUrl ? (
            <p className="mt-1 text-xs">
              {tr("既存の PR を使います", "Using the existing PR")}:{" "}
              <a href={preview.existingPrUrl} target="_blank" rel="noreferrer" className="break-all text-primary hover:underline">
                {preview.existingPrUrl}
              </a>
            </p>
          ) : (
            <p className="mt-1 text-sm font-medium">{preview.title}</p>
          )}
          {preview.files.length > 0 ? (
            <details className="mt-2 text-xs">
              <summary className="cursor-pointer text-muted-foreground">{tr(`未コミットのファイル（${preview.files.length}）。作成時にコミットします`, `Uncommitted files (${preview.files.length}). They are committed on creation.`)}</summary>
              <ul className="mt-1 max-h-32 overflow-auto font-mono">
                {preview.files.map((file) => (
                  <li key={file}>{file}</li>
                ))}
              </ul>
            </details>
          ) : null}
          {preview.body && !preview.existingPrUrl ? (
            <details className="mt-2 text-xs">
              <summary className="cursor-pointer text-muted-foreground">{tr("PR の本文", "PR description")}</summary>
              <div className="mt-1 max-h-48 overflow-auto rounded border border-border p-2">
                <Markdown content={preview.body} />
              </div>
            </details>
          ) : null}
          <p className="mt-2 text-xs text-muted-foreground">{tr("残りの変更をコミットし、ブランチを push して PR を作成します。AI は使いません。", "Commits the remaining changes, pushes the branch and creates the PR. No AI is used.")}</p>
          <div className="mt-2 flex justify-end">
            <Button size="sm" disabled={busy} onClick={onCreate}>
              <Icon name="GitPullRequest" className="size-3.5" />
              {preview.existingPrUrl ? tr("コミットして PR を更新", "Commit and update PR") : tr("PR を作成", "Create PR")}
            </Button>
          </div>
        </>
      ) : null}
    </PanelFrame>
  );
}
