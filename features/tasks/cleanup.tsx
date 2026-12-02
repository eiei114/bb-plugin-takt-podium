// 片付け: TAKT leaves old tasks behind (failed runs, finished ones, their
// clones). Pick them by state, then archive them (hidden in this list only;
// TAKT keeps them) or delete them with TAKT's own cleanup (takt_cleanup_tasks:
// the task and its worktree clone and branch, as the task list's delete does).
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import { tr } from "../../lib/i18n";
import { callTakt, ErrorLine, errorText, STATUS_LABEL, type Rpc } from "../../lib/ui";
import { ago } from "../director/work-ui";
import { FixWithAI } from "../director/fix-ui";

/** TAKT tool errors arrive as {"error": "..."}: the message itself. */
export function taktError(text: string | null): string | null {
  if (!text) return null;
  try {
    const parsed = JSON.parse(text) as { error?: unknown };
    return typeof parsed.error === "string" ? parsed.error : text;
  } catch {
    return text;
  }
}

/** A TAKT error with 「AIで直す」 (old tasks.yaml records TAKT no longer reads, missing task files, …). */
export function TaktErrorWithFix({ rpc, projectId, error, what }: { rpc: Rpc; projectId: string; error: string | null; what: string }) {
  const message = taktError(error);
  if (!message) return null;
  return (
    <div className="flex items-start gap-2">
      <div className="min-w-0 flex-1">
        <ErrorLine error={message} />
      </div>
      <FixWithAI
        rpc={rpc}
        projectId={projectId}
        title={tr(`${what}が TAKT のエラーで止まる`, `TAKT error while ${what}`)}
        problem={tr(
          `${what}で TAKT（takt-mcp）がエラーを返しました。\n\n${message}\n\n.takt/tasks.yaml に今の TAKT が読めない古い記録（古い項目名、もう無い .takt/tasks/<フォルダ> を指すタスクなど）が残っていることがよくあります。tasks.yaml を書き換える前に、git の状態を確かめ、何を消すか・直すかを説明して確認を取ってください。`,
          `TAKT (takt-mcp) returned an error while ${what}.\n\n${message}\n\nThis often means .takt/tasks.yaml still holds old records the current TAKT cannot read (old field names, tasks that point to a .takt/tasks/<folder> that no longer exists, and so on). Before rewriting tasks.yaml, check the git state, explain what you would remove or fix, and ask for confirmation.`,
        )}
      />
    </div>
  );
}

const CLEANABLE = ["failed", "exceeded", "pr_failed", "completed"] as const;
type Cleanable = (typeof CLEANABLE)[number];

interface Selected {
  kind: Cleanable;
  name: string;
  branch?: string;
  worktreePath?: string;
  summary?: string;
  completedAt?: string;
  createdAt?: string;
}

const reason = () => tr("bb-plugin-takt の「片付け」から（人が選んだ古いタスク）", "From bb-plugin-takt Cleanup (old tasks picked by a person)");

export function CleanupPanel({ rpc, projectId, archived, onArchive, onDeleted, onClose }: { rpc: Rpc; projectId: string; archived: Set<string>; onArchive: (names: string[], archived: boolean) => Promise<void>; onDeleted: () => void; onClose: () => void }) {
  const [statuses, setStatuses] = useState<Set<Cleanable>>(new Set(CLEANABLE));
  const [olderThanDays, setOlderThanDays] = useState("7");
  const [found, setFound] = useState<Selected[] | null>(null);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  // One archive / delete at a time, however fast the button is pressed; and only the newest preview counts.
  const writing = useRef(false);
  const previewId = useRef(0);

  const preview = useCallback(async (keepNotice = false) => {
    // Changing the conditions while a delete runs must not reload (and un-busy) the panel under it.
    if (writing.current) return;
    const mine = ++previewId.current;
    if (statuses.size === 0) {
      setFound([]);
      return;
    }
    setBusy("preview");
    setError(null);
    if (!keepNotice) setNotice(null);
    setConfirmDelete(false);
    try {
      const result = await callTakt<{ tasks?: Selected[] }>(rpc, projectId, "takt_cleanup_tasks", { statuses: [...statuses], reason: tr(`${reason()}・確認のみ`, `${reason()} (preview only)`) });
      const days = Number(olderThanDays);
      const cutoff = Number.isFinite(days) && days > 0 ? Date.now() - days * 86_400_000 : null;
      const list = (result.tasks ?? []).filter((task) => {
        if (cutoff === null) return true;
        const at = Date.parse(task.completedAt ?? task.createdAt ?? "");
        return Number.isNaN(at) || at < cutoff;
      });
      if (mine !== previewId.current) return;
      setFound(list);
      setChosen(new Set(list.map((task) => task.name)));
    } catch (cause) {
      if (mine === previewId.current) setError(errorText(cause));
    } finally {
      if (mine === previewId.current) setBusy(null);
    }
  }, [rpc, projectId, statuses, olderThanDays]);
  // What would go shows as soon as the panel opens, and again when the conditions change.
  useEffect(() => {
    const timer = setTimeout(() => void preview(true), 300);
    return () => clearTimeout(timer);
  }, [preview]);

  const picked = (found ?? []).filter((task) => chosen.has(task.name));

  const archive = async () => {
    if (writing.current) return;
    writing.current = true;
    setBusy("archive");
    setError(null);
    try {
      await onArchive(picked.map((task) => task.name), true);
      setNotice(tr(`${picked.length} 件をアーカイブしました（一覧から隠しただけで、TAKT には残っています）。`, `Archived ${picked.length} ${picked.length === 1 ? "task" : "tasks"} (only hidden from this list; TAKT still keeps them).`));
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      writing.current = false;
      setBusy(null);
    }
  };

  const remove = async () => {
    if (writing.current) return;
    writing.current = true;
    setBusy("delete");
    setError(null);
    try {
      const all = found !== null && picked.length === found.length && !olderThanDays.trim();
      let deleted = 0;
      const skipped: string[] = [];
      if (all) {
        // Everything with these states: one cleanup, as previewed.
        await callTakt(rpc, projectId, "takt_cleanup_tasks", { statuses: [...statuses], reason: reason(), confirm: true });
        deleted = picked.length;
      } else {
        // A choice among them: one cleanup per task, narrowed by its state and branch.
        const done = new Set<string>();
        for (const task of picked) {
          if (!task.branch) {
            skipped.push(task.name);
            continue;
          }
          const key = `${task.kind}:${task.branch}`;
          if (done.has(key)) continue;
          done.add(key);
          await callTakt(rpc, projectId, "takt_cleanup_tasks", { statuses: [task.kind], branch: task.branch, reason: reason(), confirm: true });
          deleted += picked.filter((other) => other.kind === task.kind && other.branch === task.branch).length;
        }
      }
      setNotice(
        tr(
          `${deleted} 件を削除しました（作業用 clone とブランチも TAKT が片付けました）。${skipped.length > 0 ? ` ブランチのないタスクは個別に消せないため残しました: ${skipped.join("、")}（状態でまとめて消すか、アーカイブしてください）` : ""}`,
          `Deleted ${deleted} ${deleted === 1 ? "task" : "tasks"} (TAKT also cleaned up the working clones and branches).${skipped.length > 0 ? ` Tasks without a branch cannot be deleted one by one, so they were kept: ${skipped.join(", ")} (delete them together by state, or archive them).` : ""}`,
        ),
      );
      setConfirmDelete(false);
      onDeleted();
      writing.current = false;
      await preview(true);
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      writing.current = false;
      setBusy(null);
    }
  };

  return (
    <div className="mb-3 space-y-2 rounded-lg border border-border bg-card p-3 text-sm">
      <div className="flex flex-wrap items-center gap-3">
        <span className="font-medium">{tr("片付け", "Clean up tasks")}</span>
        {CLEANABLE.map((status) => (
          <label key={status} className="flex items-center gap-1.5 text-xs">
            <Checkbox
              checked={statuses.has(status)}
              onCheckedChange={(value) => {
                const next = new Set(statuses);
                if (value === true) next.add(status);
                else next.delete(status);
                setStatuses(next);
              }}
            />
            {STATUS_LABEL[status] ?? status}
          </label>
        ))}
        <label className="flex items-center gap-1.5 text-xs">
          <input className="w-12 rounded border border-border bg-background px-1 py-0.5 text-right" value={olderThanDays} onChange={(event) => setOlderThanDays(event.target.value.replace(/[^0-9]/g, ""))} inputMode="numeric" aria-label={tr("何日より前", "Older than (days)")} />
          {tr("日より前（空欄ですべて）", "days ago (leave empty for all)")}
        </label>
        <Button size="sm" variant="ghost" disabled={statuses.size === 0 || busy !== null} onClick={() => void preview()} aria-label={tr("対象を読み直す", "Reload the list")}>
          <Icon name={busy === "preview" ? "Spinner" : "ArrowReloadHorizontal"} className={cn("size-3.5", busy === "preview" && "animate-spin")} />
        </Button>
        <Button size="sm" variant="ghost" className="ml-auto" onClick={onClose}>
          {tr("閉じる", "Close")}
        </Button>
      </div>
      <p className="text-[11px] text-muted-foreground">
        {tr(
          "アーカイブはこの一覧から隠すだけで、TAKT には残ります（「アーカイブ済みを表示」で戻せます）。削除は TAKT の片付け（takt_cleanup_tasks）で、タスクとその作業用 clone・ブランチを消します。実行中のタスクは対象になりません。",
          "Archiving only hides tasks from this list; TAKT keeps them (use \"Show archived\" to bring them back). Deleting uses TAKT's cleanup (takt_cleanup_tasks) and removes the task along with its working clone and branch. Running tasks are never included.",
        )}
      </p>
      {found !== null ? (
        found.length === 0 ? (
          <p className="text-xs text-muted-foreground">{tr("対象のタスクはありません。", "No matching tasks.")}</p>
        ) : (
          <>
            <ul className="max-h-64 divide-y divide-border overflow-auto rounded-md border border-border">
              {found.map((task) => (
                <li key={`${task.kind}:${task.name}`} className="flex flex-wrap items-center gap-x-2 gap-y-0.5 px-2 py-1.5 text-xs">
                  <Checkbox
                    checked={chosen.has(task.name)}
                    onCheckedChange={(value) => {
                      const next = new Set(chosen);
                      if (value === true) next.add(task.name);
                      else next.delete(task.name);
                      setChosen(next);
                    }}
                    aria-label={task.name}
                  />
                  <span className="shrink-0 rounded bg-muted px-1">{STATUS_LABEL[task.kind] ?? task.kind}</span>
                  <span className="min-w-[min(100%,9rem)] flex-1 truncate">{(task.summary ?? "").replace(/^#+\s*/, "").split("\n")[0] || task.name}</span>
                  <span className="min-w-0 truncate text-muted-foreground">{task.name}</span>
                  {archived.has(task.name) ? <span className="shrink-0 text-muted-foreground">{tr("アーカイブ済み", "Archived")}</span> : null}
                  <span className="shrink-0 text-muted-foreground">{ago(task.completedAt ?? task.createdAt ?? null)}</span>
                </li>
              ))}
            </ul>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs text-muted-foreground">{tr(`${picked.length} / ${found.length} 件を選択中`, `${picked.length} / ${found.length} selected`)}</span>
              <Button size="sm" variant="outline" disabled={picked.length === 0 || busy !== null} onClick={() => void archive()}>
                <Icon name="Archive" className="size-3.5" />
                {tr("アーカイブ", "Archive")}
              </Button>
              <Button size="sm" variant="destructive" disabled={picked.length === 0 || busy !== null} onClick={() => setConfirmDelete(true)}>
                <Icon name="Trash2" className="size-3.5" />
                {tr(`${picked.length} 件を削除`, `Delete ${picked.length} ${picked.length === 1 ? "task" : "tasks"}`)}
              </Button>
            </div>
            {confirmDelete ? (
              <div role="alert" className="flex flex-wrap items-center gap-2 rounded-md border border-destructive/50 bg-destructive/10 px-3 py-2 text-xs">
                <Icon name="AlertTriangle" className="size-3.5 text-destructive" />
                <span className="flex-1 text-destructive">{tr(`${picked.length} 件のタスクと、その作業用 clone・ブランチを TAKT から削除します。元に戻せません。`, `This deletes ${picked.length} ${picked.length === 1 ? "task" : "tasks"} and their working clones and branches from TAKT. This cannot be undone.`)}</span>
                <Button size="sm" variant="destructive" disabled={busy !== null} onClick={() => void remove()}>
                  {busy === "delete" ? <Icon name="Spinner" className="size-3.5 animate-spin" /> : null}
                  {tr("削除する", "Delete")}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setConfirmDelete(false)}>
                  {tr("やめる", "Cancel")}
                </Button>
              </div>
            ) : null}
          </>
        )
      ) : null}
      {notice ? <p className="text-xs text-primary">{notice}</p> : null}
      <TaktErrorWithFix rpc={rpc} projectId={projectId} error={error} what={tr("タスクの片付け", "cleaning up tasks")} />
    </div>
  );
}
