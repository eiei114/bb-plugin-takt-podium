// お掃除: what TAKT itself leaves behind (old runs, task leftovers, clones and
// branches of finished tasks; for the whole machine, TAKT's temp dirs and old
// SDK generations), with sizes, for a chosen range (this project or the
// machine too; older than N days), and one button that clears what is chosen.
// Safe things are chosen by default; things in use cannot be chosen at all.
// Shift-click picks a run of rows at once.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import { tr } from "../../lib/i18n";
import { EmptyState, ErrorLine, errorText, type Rpc } from "../../lib/ui";
import { ago } from "../director/work-ui";
import type { SweepCategory, SweepItem, SweepOptions, SweepRun, SweepScan } from "./contract";

type Section = { category: SweepCategory; title: string; description: string; machine?: boolean };
const sections = (): Section[] => [
  { category: "runs", title: tr("古い実行ログ", "Old run logs"), description: tr("TAKT の実行の記録（.takt/runs）で、タスク一覧に残っていないもの。", "TAKT run records (.takt/runs) that are no longer in the task list.") },
  { category: "leftovers", title: tr("タスクの残り", "Task leftovers"), description: tr("tasks.yaml から消えたタスクの仕様フォルダ、もう無い clone の記録・セッション、指示に添付した画像・動画。", "Spec folders of tasks removed from tasks.yaml, records and sessions of clones that no longer exist, and images and videos attached to instructions.") },
  { category: "clones", title: tr("終わったタスクの clone", "Clones of finished tasks"), description: tr("TAKT が作った作業用 clone のうち、完了したタスクのものや、どのタスクも使っていないもの。変更が残っているもの・やり直しに使うものは既定では選びません。", "Working clones created by TAKT that belong to completed tasks or are used by no task. Ones with changes left or ones used for retries are not selected by default.") },
  { category: "branches", title: tr("残った takt/* ブランチ", "Leftover takt/* branches"), description: tr("TAKT が付けた名前のブランチで、タスクにも未完了の goal にも使われていないもの。取り込み済みか、コミットがリモートにあるものだけ既定で選びます。", "Branches named by TAKT that no task or unfinished goal uses. Only ones already merged or with commits on the remote are selected by default.") },
  { category: "cache", title: tr("キャッシュ", "Cache"), description: tr("TAKT の実行環境のキャッシュ。消しても次の実行で取り直します。既定では選びません。", "Cache of TAKT's execution environment. Deleting it is safe; it is fetched again on the next run. Not selected by default.") },
  { category: "temp", title: tr("一時フォルダ", "Temp folders"), description: tr("TAKT のコード（本体とテスト）が作る名前の一時フォルダと、TAKT デーモンの空のソケット置き場。使用中のものと 6 時間以内のものは残します。", "Temp folders with names made by TAKT's code (the core and its tests), and empty socket directories of the TAKT daemon. Ones in use and ones from the last 6 hours are kept."), machine: true },
  { category: "sdk", title: tr("provider SDK の古い世代", "Old provider SDK generations"), description: tr("TAKT が ~/.takt に入れた provider ごとの SDK で、今の世代に切り替わったあと使われていないもの。", "Per-provider SDKs that TAKT installed in ~/.takt and that are no longer used after switching to the current generation."), machine: true },
];

const COLLAPSED = 6;

// On a phone's touch screen these checkboxes are how the rows to delete are
// chosen, so each one gets a 36×36px tap target around a 20px box, and the days
// field grows to 36px with 16px text (iOS only skips the zoom at 16px). Under a
// mouse `contents` leaves no box behind, so nothing here changes a desktop
// rendering; every other utility sits behind `max-md:pointer-coarse:`.
const CHECKBOX_TAP_TARGET_CLASS =
  "contents max-md:pointer-coarse:inline-flex max-md:pointer-coarse:h-9 max-md:pointer-coarse:w-9 max-md:pointer-coarse:shrink-0 max-md:pointer-coarse:items-center max-md:pointer-coarse:justify-center";
const CHECKBOX_CLASS = "max-md:pointer-coarse:size-5";
const SCOPE_LABEL_CLASS = "flex items-center gap-1.5 max-md:pointer-coarse:min-h-9";
// Each section shows six rows; on a phone this row is the only way to the rest.
// Behind `max-md:pointer-coarse:` it grows from 24px to 36px tall (8px vertical
// padding around the unchanged 16px line height), so the thumb hits it. A mouse
// and the 768px-and-up layout keep the compact row, wording and border.
const EXPAND_ROW_TAP_TARGET_CLASS = "max-md:pointer-coarse:min-h-9 max-md:pointer-coarse:py-2";
// 16px, not `text-base`: this theme's --text-base is 15px, which iOS still zooms.
const DAYS_INPUT_CLASS =
  "w-14 rounded border border-border bg-background px-1 py-0.5 text-right max-md:pointer-coarse:h-9 max-md:pointer-coarse:w-16 max-md:pointer-coarse:px-1.5 max-md:pointer-coarse:text-[16px]";
const OPTIONS_KEY = "bb-plugin-takt.sweep";
const DEFAULT_OPTIONS: SweepOptions = { machine: false, olderThanDays: 7 };

function readOptions(): SweepOptions {
  try {
    const stored = JSON.parse(window.localStorage.getItem(OPTIONS_KEY) ?? "null") as Partial<SweepOptions> | null;
    return {
      machine: typeof stored?.machine === "boolean" ? stored.machine : DEFAULT_OPTIONS.machine,
      olderThanDays: typeof stored?.olderThanDays === "number" && stored.olderThanDays >= 0 ? Math.floor(stored.olderThanDays) : DEFAULT_OPTIONS.olderThanDays,
    };
  } catch {
    return DEFAULT_OPTIONS;
  }
}

function storeOptions(options: SweepOptions): void {
  try {
    window.localStorage.setItem(OPTIONS_KEY, JSON.stringify(options));
  } catch {
    // Per-viewer convenience only.
  }
}

export function formatBytes(bytes: number | null): string {
  if (bytes === null) return "—";
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value >= 100 ? value.toFixed(0) : value.toFixed(1)} ${units[unit]}`;
}

const selectable = (item: SweepItem) => item.blocked === null;
const sumBytes = (items: SweepItem[]) => items.reduce((sum, item) => sum + (item.bytes ?? 0), 0);

export function SweepTab({ rpc, projectId }: { rpc: Rpc; projectId: string }) {
  const [options, setOptions] = useState<SweepOptions>(readOptions);
  const [daysText, setDaysText] = useState(String(options.olderThanDays));
  const [scan, setScan] = useState<SweepScan | null>(null);
  /** The range the shown scan was made with (what a run uses). */
  const [scanned, setScanned] = useState<SweepOptions | null>(null);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<"scan" | "run" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ run: SweepRun; freed: number } | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [open, setOpen] = useState<Set<SweepCategory>>(new Set());
  // One run at a time however fast the button is pressed; only the newest scan counts.
  const running = useRef(false);
  const scanId = useRef(0);
  // Shift-click: the row clicked last, and whether shift was held on this click.
  const anchor = useRef<string | null>(null);
  const shift = useRef(false);

  const load = useCallback(
    async (range: SweepOptions) => {
      if (running.current) return;
      const mine = ++scanId.current;
      setBusy("scan");
      setError(null);
      setConfirm(false);
      try {
        const next = await rpc.call("sweep_scan", { projectId, ...range });
        if (mine !== scanId.current) return;
        setScan(next);
        setScanned(range);
        setChosen(new Set(next.items.filter((item) => item.defaultOn && selectable(item)).map((item) => item.id)));
        anchor.current = null;
      } catch (cause) {
        if (mine === scanId.current) setError(errorText(cause));
      } finally {
        if (mine === scanId.current) setBusy(null);
      }
    },
    [rpc, projectId],
  );
  // Scan when the tab opens and again when the range changes (after typing settles).
  useEffect(() => {
    storeOptions(options);
    const timer = setTimeout(() => void load(options), 400);
    return () => clearTimeout(timer);
  }, [load, options]);

  const items = scan?.items ?? [];
  const picked = useMemo(() => items.filter((item) => chosen.has(item.id) && selectable(item)), [items, chosen]);
  const pickedBytes = sumBytes(picked);
  const pickedCount = picked.reduce((sum, item) => sum + item.count, 0);

  const toggle = (ids: string[], on: boolean) => {
    const next = new Set(chosen);
    for (const id of ids) {
      if (on) next.add(id);
      else next.delete(id);
    }
    setChosen(next);
  };

  /** A row's checkbox: with shift, every selectable row between the last clicked one and this one takes this value. */
  const clickRow = (rows: SweepItem[], item: SweepItem, on: boolean) => {
    const from = anchor.current ? rows.findIndex((row) => row.id === anchor.current) : -1;
    const to = rows.findIndex((row) => row.id === item.id);
    if (shift.current && from >= 0 && to >= 0) {
      const [start, end] = from < to ? [from, to] : [to, from];
      toggle(rows.slice(start, end + 1).filter(selectable).map((row) => row.id), on);
    } else {
      toggle([item.id], on);
    }
    anchor.current = item.id;
    shift.current = false;
  };

  const sweep = async () => {
    if (running.current || picked.length === 0 || !scanned) return;
    running.current = true;
    setBusy("run");
    setError(null);
    setResult(null);
    try {
      const run = await rpc.call("sweep_run", { projectId, ...scanned, ids: picked.map((item) => item.id) });
      const removed = new Set(run.removed);
      setResult({ run, freed: sumBytes(picked.filter((item) => removed.has(item.id))) });
      setConfirm(false);
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      running.current = false;
      setBusy(null);
    }
    await load(scanned);
  };

  const labelOf = (id: string) => items.find((item) => item.id === id)?.label ?? id.replace(/^[a-z]+:/, "");
  const sectionList = sections().filter((section) => !section.machine || scanned?.machine);
  const stale = scanned !== null && (scanned.machine !== options.machine || scanned.olderThanDays !== options.olderThanDays);

  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-border bg-card p-3 text-sm">
        <div className="flex flex-wrap items-center gap-2">
          <Icon name="Trash2" className="size-4 text-muted-foreground" />
          <span className="font-medium">{tr("お掃除", "Cleanup")}</span>
          {scan ? (
            <span className="text-xs text-muted-foreground">
              {tr(`見つかったもの ${formatBytes(sumBytes(items))}・選択中 ${picked.length} 項目（${pickedCount} 件）${formatBytes(pickedBytes)}`, `Found ${formatBytes(sumBytes(items))} · ${picked.length} ${picked.length === 1 ? "item" : "items"} selected (${pickedCount} ${pickedCount === 1 ? "entry" : "entries"}) ${formatBytes(pickedBytes)}`)}
            </span>
          ) : null}
          <Button size="sm" variant="ghost" className="ml-auto" disabled={busy !== null} onClick={() => void load(options)} aria-label={tr("調べ直す", "Rescan")}>
            <Icon name={busy === "scan" ? "Spinner" : "ArrowReloadHorizontal"} className={cn("size-3.5", busy === "scan" && "animate-spin")} />
          </Button>
          <Button size="sm" variant="destructive" disabled={busy !== null || picked.length === 0 || stale} onClick={() => setConfirm(true)}>
            <Icon name="Trash2" className="size-3.5" />
            {tr(`まとめて片付ける（${formatBytes(pickedBytes)}）`, `Clean up all (${formatBytes(pickedBytes)})`)}
          </Button>
        </div>

        <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1.5 rounded-md border border-border px-2.5 py-2 text-xs">
          <span className="font-medium">{tr("範囲", "Scope")}</span>
          <label className={cn(SCOPE_LABEL_CLASS, "text-muted-foreground")}>
            <Checkbox className={CHECKBOX_CLASS} checked disabled aria-label={tr("このプロジェクト", "This project")} />
            {tr("このプロジェクト（.takt・clone・takt/* ブランチ）", "This project (.takt, clones, takt/* branches)")}
          </label>
          <label className={SCOPE_LABEL_CLASS}>
            <Checkbox className={CHECKBOX_CLASS} checked={options.machine} disabled={busy === "run"} onCheckedChange={(value) => setOptions({ ...options, machine: value === true })} />
            {tr("このマシンの TAKT 共通のもの（一時フォルダ・古い SDK）", "TAKT items shared on this machine (temp folders, old SDKs)")}
          </label>
          <label className="flex items-center gap-1.5">
            {tr("最後の更新が", "Last updated more than")}
            <input
              className={DAYS_INPUT_CLASS}
              value={daysText}
              inputMode="numeric"
              aria-label={tr("何日より前", "Days ago")}
              disabled={busy === "run"}
              onChange={(event) => {
                const text = event.target.value.replace(/[^0-9]/g, "").slice(0, 4);
                setDaysText(text);
                setOptions({ ...options, olderThanDays: text === "" ? 0 : Number(text) });
              }}
            />
            {tr("日より前のもの（空欄・0 ですべて）", "days ago (blank or 0 for all)")}
          </label>
        </div>

        <p className="mt-2 text-[11px] text-muted-foreground">
          {tr(
            "TAKT 自身が作ったものだけが対象です（TAKT の実行の記録・タスクの記録・作業用 clone・TAKT が名前を付けたブランチ、TAKT のコードが作る一時フォルダ、TAKT が入れた SDK）。エージェントや人が置いたファイルは、.takt や一時フォルダの中にあっても対象にしません。待機中・実行中のタスクのもの、未完了の goal のブランチ、使用中のもの、1 時間以内に書き込まれたものも残します。チェックは Shift を押しながらクリックすると、その間の行をまとめて切り替えられます。失敗したタスクの記録は「タスク」タブの「片付け」で消せます。",
            "Only things TAKT itself created are targeted (TAKT run records, task records, working clones, branches named by TAKT, temp folders made by TAKT's code, and SDKs installed by TAKT). Files placed by agents or people are never targeted, even inside .takt or temp folders. Things belonging to pending or running tasks, branches of unfinished goals, things in use, and things written to within the last hour are kept too. Shift-click a checkbox to toggle every row in between at once. Records of failed tasks can be removed with Clean up in the Tasks tab.",
          )}
        </p>

        {confirm ? (
          <div role="alert" className="mt-2 flex flex-wrap items-center gap-2 rounded-md border border-destructive/50 bg-destructive/10 px-3 py-2 text-xs">
            <Icon name="AlertTriangle" className="size-3.5 text-destructive" />
            <span className="flex-1 text-destructive">
              {tr(
                `選んだ ${picked.length} 項目（${pickedCount} 件・約 ${formatBytes(pickedBytes)}）を削除します。元に戻せません。直前に同じ範囲でもう一度調べて、使用中になったものは残します。`,
                `This deletes the ${picked.length} ${picked.length === 1 ? "item" : "items"} you selected (${pickedCount} ${pickedCount === 1 ? "entry" : "entries"}, about ${formatBytes(pickedBytes)}). This cannot be undone. The same scope is scanned again just before, and anything that has become in use is kept.`,
              )}
            </span>
            <Button size="sm" variant="destructive" disabled={busy !== null} onClick={() => void sweep()}>
              {busy === "run" ? <Icon name="Spinner" className="size-3.5 animate-spin" /> : null}
              {tr("片付ける", "Clean up")}
            </Button>
            <Button size="sm" variant="ghost" disabled={busy === "run"} onClick={() => setConfirm(false)}>
              {tr("やめる", "Cancel")}
            </Button>
          </div>
        ) : null}
        {result ? (
          <div className="mt-2 space-y-1 text-xs">
            <p className="text-primary">
              {tr(
                `${result.run.removed.length} 項目を片付けました（約 ${formatBytes(result.freed)} 空きました）。`,
                `Cleaned up ${result.run.removed.length} ${result.run.removed.length === 1 ? "item" : "items"} (freed about ${formatBytes(result.freed)}).`,
              )}
            </p>
            {result.run.skipped.length > 0 ? (
              <p className="text-muted-foreground">{tr("残したもの", "Kept")}: {result.run.skipped.map((entry) => `${labelOf(entry.id)} (${entry.reason})`).join(", ")}</p>
            ) : null}
            {result.run.errors.map((entry) => (
              <ErrorLine key={entry.id} error={`${labelOf(entry.id)}: ${entry.error}`} />
            ))}
          </div>
        ) : null}
        <ErrorLine error={error} />
        {scan && scan.warnings.length > 0 ? (
          <ul className="mt-2 space-y-0.5 text-xs text-amber-700 dark:text-amber-400">
            {scan.warnings.map((warning) => (
              <li key={warning}>{warning}</li>
            ))}
          </ul>
        ) : null}
      </div>

      {scan === null || (busy === "scan" && stale) ? (
        <EmptyState>{busy === "scan" ? tr("調べています…（10 秒ほどかかることがあります）", "Scanning… (this can take about 10 seconds)") : tr("まだ調べていません。", "Not scanned yet.")}</EmptyState>
      ) : items.length === 0 ? (
        <EmptyState>{tr("この範囲には片付けるものはありませんでした。", "Nothing to clean up in this scope.")}</EmptyState>
      ) : (
        sectionList.map((section) => {
          const rows = items.filter((item) => item.category === section.category);
          if (rows.length === 0) return null;
          const free = rows.filter(selectable);
          const allOn = free.length > 0 && free.every((item) => chosen.has(item.id));
          const expanded = open.has(section.category) || rows.length <= COLLAPSED;
          const shown = expanded ? rows : rows.slice(0, COLLAPSED);
          return (
            <section key={section.category} className="rounded-lg border border-border">
              <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2">
                <label className={CHECKBOX_TAP_TARGET_CLASS}>
                  <Checkbox className={CHECKBOX_CLASS} checked={allOn} disabled={free.length === 0 || busy === "run"} onCheckedChange={(value) => toggle(free.map((item) => item.id), value === true)} aria-label={tr(`${section.title}をすべて選ぶ`, `Select all: ${section.title}`)} />
                </label>
                <span className="text-sm font-medium">{section.title}</span>
                {section.machine ? <span className="rounded bg-muted px-1 text-[10px] text-muted-foreground">{tr("このマシンの TAKT 共通", "Shared on this machine")}</span> : null}
                <span className="ml-auto text-xs text-muted-foreground">
                  {tr(`${rows.length} 項目・${formatBytes(sumBytes(rows))}`, `${rows.length} ${rows.length === 1 ? "item" : "items"} · ${formatBytes(sumBytes(rows))}`)}
                </span>
              </div>
              <p className="px-3 pt-2 text-[11px] text-muted-foreground">{section.description}</p>
              <ul className="divide-y divide-border">
                {shown.map((item) => (
                  <li key={item.id} className="flex items-start gap-2 px-3 py-1.5 text-xs">
                    <label className={CHECKBOX_TAP_TARGET_CLASS}>
                      <Checkbox
                        className={cn("mt-0.5", CHECKBOX_CLASS)}
                        checked={chosen.has(item.id) && selectable(item)}
                        disabled={!selectable(item) || busy === "run"}
                        onClick={(event) => {
                          shift.current = event.shiftKey;
                        }}
                        onCheckedChange={(value) => clickRow(rows, item, value === true)}
                        aria-label={item.label}
                      />
                    </label>
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-mono" title={item.where}>
                        {item.label}
                        {item.count > 1 ? <span className="ml-1 font-sans text-muted-foreground">{tr(`（${item.count} 件）`, `(${item.count} entries)`)}</span> : null}
                      </div>
                      {item.note ? <div className="text-muted-foreground">{item.note}</div> : null}
                      {item.blocked ? <div className="text-amber-700 dark:text-amber-400">{tr("消せません", "Cannot delete")}: {item.blocked}</div> : null}
                    </div>
                    {item.touchedAt ? <span className="shrink-0 text-muted-foreground" title={tr("最後の更新", "Last updated")}>{ago(new Date(item.touchedAt).toISOString())}</span> : null}
                    <span className="w-16 shrink-0 text-right tabular-nums text-muted-foreground">{formatBytes(item.bytes)}</span>
                  </li>
                ))}
              </ul>
              {rows.length > COLLAPSED ? (
                <button
                  type="button"
                  className={cn("w-full border-t border-border px-3 py-1 text-left text-xs text-muted-foreground hover:text-foreground", EXPAND_ROW_TAP_TARGET_CLASS)}
                  onClick={() => {
                    const next = new Set(open);
                    if (next.has(section.category)) next.delete(section.category);
                    else next.add(section.category);
                    setOpen(next);
                  }}
                >
                  {expanded ? tr("たたむ", "Collapse") : tr(`ほか ${rows.length - COLLAPSED} 項目を表示`, `Show ${rows.length - COLLAPSED} more ${rows.length - COLLAPSED === 1 ? "item" : "items"}`)}
                </button>
              ) : null}
            </section>
          );
        })
      )}
    </div>
  );
}
