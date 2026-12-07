// TAKT update panel (the "更新" sub-tab of Settings): what is installed, what is
// new, the update / rollback job, and the managed SDKs.
//
// Nothing is installed without a confirmation step, and the host refuses while
// runs are active unless the user says to go on anyway.
import { useCallback, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import { errorText, formatTime, WRAP_TEXT_CLASS } from "../../lib/ui";
import { tr } from "../../lib/i18n";
import { lang } from "../../lib/lang";
import type { Rpc } from "../../lib/ui";
import type { Changelog, SdkRow, UpdateCheck, UpdateCheckResult, UpdateJobStatus, UpdateState, UpdateStatus } from "./contract";
import { FixWithAI } from "../director/fix-ui";

const POLL_MS = 2000;
const VIA_LABEL: Record<string, string> = {
  npm: "npm",
  mise: "mise",
  get plugin() { return tr("プラグイン", "Plugin"); },
  get other() { return tr("その他", "Other"); },
};
const SDK_LABEL: Record<string, string> = {
  "claude-sdk": "Claude Agent SDK",
  codex: "Codex SDK",
  opencode: "OpenCode",
  pi: "Pi",
  "deepseek-harness": "DeepSeek Harness",
};

// The version picker on a phone's touch screen: 40px tall with 16px text, so it
// is a comfortable tap target and iOS does not zoom the page when the list
// opens. `text-[16px]`, not `text-base`: this theme's --text-base is 15px, which
// iOS still zooms. It needs `!` because the page's own coarse-pointer rule for
// form fields (MOBILE_PAGE_CLASS on the app root) asks for that 15px through a
// descendant selector, which outranks a plain utility on the select itself.
// Under a mouse the select keeps its 32px / 12px rendering.
const COARSE_POINTER_SELECT_CLASS =
  "max-md:pointer-coarse:h-10 max-md:pointer-coarse:text-[16px]!";
// The Install button sits on the same row; 40px on a touch screen so the pair
// lines up and the button is as easy to hit as the select.
const COARSE_POINTER_INSTALL_CLASS = "max-md:pointer-coarse:h-10";

// ---------------------------------------------------------------------------
// Pieces

function Chip({ tone, children }: { tone: "ok" | "warn" | "bad" | "muted"; children: ReactNode }) {
  const style = {
    ok: "bg-primary/10 text-primary",
    warn: "bg-amber-500/15 text-amber-700 dark:text-amber-400",
    bad: "bg-destructive/15 text-destructive",
    muted: "bg-muted text-muted-foreground",
  }[tone];
  return <span className={cn("inline-flex shrink-0 items-center rounded px-1.5 py-0.5 text-[11px] font-medium", style)}>{children}</span>;
}

/** Inline `code` spans of a changelog entry. */
function Inline({ text }: { text: string }) {
  return (
    <>
      {text.split(/(`[^`]+`)/g).map((part, index) =>
        part.startsWith("`") && part.endsWith("`") && part.length > 2 ? (
          <code key={index} className="rounded bg-muted px-1 font-mono text-[0.92em]">
            {part.slice(1, -1)}
          </code>
        ) : (
          <span key={index}>{part}</span>
        ),
      )}
    </>
  );
}

function CheckRow({ check, rpc, projectId }: { check: UpdateCheckResult; rpc: Rpc; projectId: string }) {
  const icon = { ok: "CircleCheck", warn: "AlertTriangle", fail: "CircleX", skip: "Circle" }[check.status];
  const tone = { ok: "text-primary", warn: "text-amber-600 dark:text-amber-400", fail: "text-destructive", skip: "text-muted-foreground" }[check.status];
  return (
    <li className="flex items-start gap-2 px-3 py-1.5 text-xs">
      <Icon name={icon} className={cn("mt-0.5 size-3.5 shrink-0", tone)} />
      <div className="min-w-0 flex-1">
        <div className="font-medium">{check.label}</div>
        {check.detail ? <div className="whitespace-pre-wrap break-words text-muted-foreground">{check.detail}</div> : null}
      </div>
      {check.status === "warn" || check.status === "fail" ? (
        <FixWithAI rpc={rpc} projectId={projectId} title={tr(`TAKT の確認「${check.label}」が${check.status === "fail" ? "失敗" : "警告"}`, `TAKT check "${check.label}" ${check.status === "fail" ? "failed" : "warned"}`)} problem={tr(`確認: ${check.label}（${check.status}）\n${check.detail ?? ""}`, `Check: ${check.label} (${check.status})\n${check.detail ?? ""}`)} />
      ) : null}
    </li>
  );
}

function LogTail({ job }: { job: UpdateJobStatus }) {
  const ref = useRef<HTMLPreElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.scrollTop = ref.current.scrollHeight;
  }, [job.tail.length]);
  return (
    <pre ref={ref} className="max-h-48 overflow-auto whitespace-pre-wrap break-words rounded bg-muted/60 p-2 font-mono text-[11px] leading-relaxed">
      {job.tail.join("\n")}
    </pre>
  );
}

// ---------------------------------------------------------------------------
// Installs on PATH

function Installs({ status, rpc, projectId }: { status: UpdateStatus; rpc: Rpc; projectId: string }) {
  // Another version of a command than the one in use (an old install earlier or later on PATH).
  const activeVersion = (command: string) => status.installs.find((install) => install.command === command && install.active)?.version ?? null;
  const stray = status.installs.filter((install) => install.version && activeVersion(install.command) && install.version !== activeVersion(install.command));
  const [open, setOpen] = useState(stray.length > 0);
  return (
    <div>
      <button type="button" className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground" onClick={() => setOpen(!open)} aria-expanded={open}>
        <Icon name={open ? "ChevronDown" : "ChevronRight"} className="size-3.5" />
        {tr(`PATH 上の takt / takt-mcp / takt-acp（${status.installs.length} 件）`, `takt / takt-mcp / takt-acp on PATH (${status.installs.length})`)}
        {stray.length > 0 ? <span className="ml-1 text-amber-600 dark:text-amber-400">{tr(`別のバージョンが ${stray.length} 件`, `${stray.length} other ${stray.length === 1 ? "version" : "versions"}`)}</span> : null}
      </button>
      {open ? (
        <ul className="mt-1.5 divide-y divide-border overflow-hidden rounded-md border border-border text-xs">
          {status.installs.map((install) => (
            <li key={`${install.command}:${install.path}`} className="flex flex-wrap items-center gap-x-2 gap-y-0.5 px-2.5 py-1.5">
              <span className="font-medium">{install.command}</span>
              {install.version ? <Chip tone="muted">{install.version}</Chip> : null}
              <Chip tone="muted">{VIA_LABEL[install.via] ?? install.via}</Chip>
              {install.active ? <Chip tone="ok">{tr("使用中", "In use")}</Chip> : null}
              {stray.includes(install) ? (
                <>
                  <Chip tone="warn">{tr(`使用中（${activeVersion(install.command)}）と別のバージョン`, `Different from the version in use (${activeVersion(install.command)})`)}</Chip>
                  <FixWithAI
                    rpc={rpc}
                    projectId={projectId}
                    title={tr(`PATH に別のバージョンの ${install.command}（${install.version}）がある`, `A different version of ${install.command} (${install.version}) is on PATH`)}
                    problem={[tr(`使用中: ${install.command} ${activeVersion(install.command)}`, `In use: ${install.command} ${activeVersion(install.command)}`), tr(`別のもの: ${install.command} ${install.version}（${VIA_LABEL[install.via] ?? install.via}）`, `Other: ${install.command} ${install.version} (${VIA_LABEL[install.via] ?? install.via})`), tr(`パス: ${install.path}${install.realPath && install.realPath !== install.path ? ` → ${install.realPath}` : ""}`, `Path: ${install.path}${install.realPath && install.realPath !== install.path ? ` → ${install.realPath}` : ""}`), install.note ? tr(`メモ: ${install.note}`, `Note: ${install.note}`) : "", "", tr("PATH 上の takt / takt-mcp / takt-acp（bb のホストの PATH）:", "takt / takt-mcp / takt-acp on PATH (the PATH of the bb host):"), ...status.installs.map((entry) => `- ${entry.command} ${entry.version ?? "?"} ${entry.path}${entry.active ? tr("（使用中）", " (in use)") : ""}`), "", tr("使わない方を片付けるか、使う方に揃えてください。アンインストールする前に確認してください。", "Clean up the one that is not used, or align everything to the one that is. Confirm with me before uninstalling anything.")].join("\n")}
                  />
                </>
              ) : null}
              <span className="min-w-0 basis-full break-all text-[11px] text-muted-foreground">
                {install.path}
                {install.realPath && install.realPath !== install.path ? ` → ${install.realPath}` : ""}
              </span>
              {install.note ? <span className="basis-full text-[11px] text-muted-foreground">{install.note}</span> : null}
            </li>
          ))}
        </ul>
      ) : null}
      <p className="mt-1 text-[11px] text-muted-foreground">{tr("bb のホストが使う PATH で探しています。ターミナルの PATH とは異なる場合があります。", "Searched using the PATH of the bb host. It may differ from your terminal's PATH.")}</p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Changelog

function ChangelogView({ log }: { log: Changelog }) {
  const breaking = log.versions.flatMap((version) =>
    version.sections.flatMap((section) => section.entries.filter((entry) => entry.breaking).map((entry) => ({ version: version.version, ...entry }))),
  );
  return (
    <div className="space-y-2">
      {breaking.length > 0 ? (
        <div role="alert" className="rounded-md border border-destructive/40 bg-destructive/5 p-2.5">
          <div className="mb-1 flex items-center gap-1.5 text-xs font-semibold text-destructive">
            <Icon name="AlertTriangle" className="size-3.5" />
            {tr("互換性に関わる変更（BREAKING）", "Breaking changes (BREAKING)")}
          </div>
          <ul className="space-y-2">
            {breaking.map((entry, index) => (
              <li key={index} className="text-xs">
                <div>
                  <Chip tone="bad">{entry.version}</Chip> <Inline text={entry.text} />
                </div>
                {entry.affects.length > 0 ? (
                  <div className="mt-0.5 flex flex-wrap items-center gap-1 text-[11px] font-medium text-destructive">
                    <Icon name="Info" className="size-3" />
                    {tr(`あなたの設定に関係しそうです: ${entry.affects.join(" / ")}`, `May affect your settings: ${entry.affects.join(" / ")}`)}
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">{tr("互換性を壊す変更（BREAKING）はありません。", "No breaking changes (BREAKING).")}</p>
      )}
      {log.versions.map((version) => (
        <details key={version.version} className="rounded-md border border-border">
          <summary className="cursor-pointer px-2.5 py-1.5 text-xs font-medium">
            {version.version}
            {version.date ? <span className="ml-2 font-normal text-muted-foreground">{version.date}</span> : null}
          </summary>
          <div className="space-y-2 border-t border-border px-2.5 py-2">
            {version.sections.map((section) => (
              <div key={section.heading}>
                <div className="mb-0.5 text-[11px] font-semibold text-muted-foreground">{section.heading}</div>
                <ul className="list-disc space-y-1 pl-4 text-xs">
                  {section.entries.map((entry, index) => (
                    <li key={index} className={entry.breaking ? "font-medium text-destructive" : undefined}>
                      {entry.breaking ? <Chip tone="bad">BREAKING</Chip> : null} <Inline text={entry.text} />
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </details>
      ))}
      {log.source ? (
        <a href={log.source} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground">
          <Icon name="ExternalLink" className="size-3" />
          {tr("GitHub の変更履歴を開く", "Open the changelog on GitHub")}
        </a>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// The update panel

type Confirm = { action: "update" | "rollback"; version: string } | null;

export function UpdatePanel({ rpc, projectId }: { rpc: Rpc; projectId: string }) {
  const [status, setStatus] = useState<UpdateStatus | null>(null);
  const [check, setCheck] = useState<UpdateCheck | null>(null);
  const [changelog, setChangelog] = useState<Changelog | null>(null);
  const [job, setJob] = useState<UpdateJobStatus | null>(null);
  const [state, setState] = useState<UpdateState | null>(null);
  const [confirm, setConfirm] = useState<Confirm>(null);
  const [force, setForce] = useState(false);
  const [pickVersion, setPickVersion] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [blockers, setBlockers] = useState<string[]>([]);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const loadStatus = useCallback(async () => {
    const next = await rpc.call("update_status", { projectId });
    if (!alive.current) return next;
    setStatus(next);
    setState((current) => (current && current.phase === "running" ? current : next.state));
    return next;
  }, [rpc, projectId]);

  const loadCheck = useCallback(
    async (refresh: boolean) => {
      const next = await rpc.call("update_check", { projectId, refresh });
      if (alive.current) setCheck(next);
      return next;
    },
    [rpc, projectId],
  );

  const pollJob = useCallback(async () => {
    const result = await rpc.call("update_job", { projectId });
    if (!alive.current) return result;
    setJob(result.job);
    if (result.state) setState(result.state);
    return result;
  }, [rpc, projectId]);

  // First load: status, the cached check, and whether a job is already going.
  useEffect(() => {
    loadStatus().catch((cause) => setError(errorText(cause)));
    loadCheck(false).catch((cause) => setError(errorText(cause)));
    pollJob().catch(() => undefined);
  }, [loadStatus, loadCheck, pollJob]);

  // Follow a running job; when it ends the host runs the checks and the panel reloads.
  const running = job?.running === true || state?.phase === "running";
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => {
      pollJob()
        .then((result) => {
          if (!result.job.running && result.state?.phase !== "running") {
            void loadStatus();
            void loadCheck(false);
          }
        })
        .catch(() => undefined);
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [running, pollJob, loadStatus, loadCheck]);

  // The changelog for the version the update would install.
  const installed = check?.installed ?? status?.version ?? null;
  const latest = check?.latest ?? null;
  useEffect(() => {
    if (!check?.available || !installed || !latest) {
      setChangelog(null);
      return;
    }
    rpc.call("update_changelog", { projectId, from: installed, to: latest }).then(
      (result) => alive.current && setChangelog(result),
      (cause) => setError(errorText(cause)),
    );
  }, [rpc, projectId, check?.available, installed, latest]);

  // update_start / update_check: one at a time, even before the disabled buttons re-render.
  const acting = useRef(false);
  const start = async (action: "update" | "rollback", version: string) => {
    if (acting.current) return;
    acting.current = true;
    setBusy("start");
    setError(null);
    setBlockers([]);
    try {
      const result = await rpc.call("update_start", { projectId, action, version, force });
      if (!result.ok) {
        setError(result.error);
        setBlockers(result.blockers);
        return;
      }
      setConfirm(null);
      setForce(false);
      if (result.job) setJob(result.job);
      setState({ action, from: installed, to: version, startedAt: new Date().toISOString(), finishedAt: null, phase: "running", failedStep: null, checks: [], message: null });
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      acting.current = false;
      setBusy(null);
    }
  };

  const refresh = async () => {
    if (acting.current) return;
    acting.current = true;
    setBusy("refresh");
    setError(null);
    try {
      await Promise.all([loadStatus(), loadCheck(true)]);
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      acting.current = false;
      setBusy(null);
    }
  };

  const work = status ? status.activeWork.runners.length + status.activeWork.tasks.length : 0;
  const versions = (check?.versions ?? []).filter((version) => version !== status?.version).slice().reverse();
  const canStart = status !== null && status.cannotUpdate === null && !running;

  return (
    <div className="space-y-4">
      <section className="rounded-lg border border-border bg-card p-3">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-sm font-semibold">{tr("TAKT 本体", "TAKT itself")}</h2>
          {status?.version ? <Chip tone="muted">{tr(`インストール済み ${status.version}`, `Installed ${status.version}`)}</Chip> : null}
          {check?.latest ? <Chip tone="muted">{tr(`最新 ${check.latest}`, `Latest ${check.latest}`)}</Chip> : null}
          {check?.available ? <Chip tone="warn">{tr("更新があります", "Update available")}</Chip> : check?.latest && check.installed ? <Chip tone="ok">{tr("最新です", "Up to date")}</Chip> : null}
          <div className="ml-auto flex items-center gap-2">
            {check?.checkedAt ? <span className="text-[11px] text-muted-foreground">{tr("確認: ", "Checked: ")}{formatTime(check.checkedAt)}</span> : null}
            <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => void refresh()}>
              <Icon name={busy === "refresh" ? "Spinner" : "ArrowReloadHorizontal"} className="size-3.5" />
              {tr("再確認", "Check again")}
            </Button>
          </div>
        </div>

        {status ? (
          <div className="mt-2 space-y-2 text-xs">
            <div className="text-muted-foreground">
              {tr("使用中の takt: ", "takt in use: ")}<span className="break-all text-foreground">{status.binary ?? tr("見つかりません", "not found")}</span>
              {status.root ? <span className="break-all"> → {status.root}</span> : null}
            </div>
            {status.warnings.map((warning) => (
              <div key={warning} className="flex items-start gap-1.5 rounded-md bg-amber-500/10 px-2 py-1.5 text-amber-800 dark:text-amber-300">
                <Icon name="AlertTriangle" className="mt-0.5 size-3.5 shrink-0" />
                <span className="min-w-0 break-words [overflow-wrap:anywhere]">{warning}</span>
              </div>
            ))}
            <Installs status={status} rpc={rpc} projectId={projectId} />
          </div>
        ) : (
          <p className="mt-2 text-xs text-muted-foreground">{tr("読み込み中…", "Loading…")}</p>
        )}
        {check?.error ? <p className="mt-2 text-xs text-muted-foreground">{check.error}</p> : null}
        {error ? (
          <p role="alert" className="mt-2 whitespace-pre-wrap break-words text-sm text-destructive">
            {error}
          </p>
        ) : null}
        {blockers.length > 0 ? (
          <ul className="mt-1 list-disc pl-5 text-xs text-destructive">
            {blockers.map((blocker) => (
              <li key={blocker}>{blocker}</li>
            ))}
          </ul>
        ) : null}
      </section>

      {check?.available && changelog && !running ? (
        <section className="rounded-lg border border-border bg-card p-3">
          <h3 className="mb-2 text-sm font-semibold">
            {tr(`変更点（${installed} → ${latest}）${changelog.lang === "ja" ? "" : "・英語"}`, `Changes (${installed} → ${latest})${changelog.lang === "en" ? "" : " (Japanese)"}`)}
          </h3>
          {changelog.error ? <p className="text-xs text-muted-foreground">{changelog.error}</p> : <ChangelogView log={changelog} />}
        </section>
      ) : null}

      {/* Update, rollback */}
      <section className="rounded-lg border border-border bg-card p-3">
        <h3 className="mb-2 text-sm font-semibold">{tr("更新と巻き戻し", "Update and roll back")}</h3>
        {status?.cannotUpdate ? (
          <p className="text-xs text-muted-foreground">
            <Icon name="Info" className="mr-1 inline size-3.5" />
            {status.cannotUpdate}
          </p>
        ) : null}
        {work > 0 && !running ? (
          <div className="mb-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-2 text-xs text-amber-800 dark:text-amber-300">
            <div className="mb-1 font-medium">{tr("実行中の作業があります。終わってから更新することをおすすめします。", "Work is in progress. We recommend updating after it finishes.")}</div>
            <ul className="list-disc pl-5">
              {status?.activeWork.runners.map((entry) => <li key={entry}>{entry}</li>)}
              {status?.activeWork.tasks.map((entry) => <li key={entry}>{tr("タスク: ", "Task: ")}{entry}</li>)}
            </ul>
            <label className="mt-1.5 flex items-center gap-1.5">
              <input type="checkbox" checked={force} onChange={(event) => setForce(event.target.checked)} />
              {tr("実行中でも更新する", "Update even while work is running")}
            </label>
          </div>
        ) : null}

        {confirm ? (
          <div className="rounded-md border border-border bg-muted/40 p-2.5 text-xs">
            <div className="mb-1 font-medium">
              {confirm.action === "update" ? tr(`TAKT を ${confirm.version} に更新します`, `Update TAKT to ${confirm.version}`) : tr(`TAKT を ${confirm.version} に戻します`, `Roll TAKT back to ${confirm.version}`)}
            </div>
            <ol className="mb-2 list-decimal space-y-0.5 pl-5 text-muted-foreground">
              <li>
                <code>npm install -g takt@{confirm.version}</code>（{status?.prefix}）
              </li>
              <li>
                {lang() === "ja" ? <><code>takt update</code> で、導入済みの管理 SDK をそのバージョンの固定版に合わせる</> : <>Align the installed managed SDKs with that version's pinned versions using <code>takt update</code></>}
              </li>
              <li>{tr("takt --version、runtime.yaml / config.yaml の検証、takt-acp-bb の自己診断を確認し、takt-mcp を再起動する", "Check takt --version, the runtime.yaml / config.yaml validation and the takt-acp-bb self-diagnosis, then restart takt-mcp")}</li>
            </ol>
            {confirm.action === "update" && status?.version ? (
              <p className="mb-2 text-muted-foreground">{tr(`問題があれば ${status.version} に戻せます。`, `If something goes wrong, you can roll back to ${status.version}.`)}</p>
            ) : null}
            {work > 0 && !force ? <p className="mb-2 text-destructive">{tr("実行中の作業があるため、上の「実行中でも更新する」を選ぶまで開始できません。", "Work is in progress, so this cannot start until you select \"Update even while work is running\" above.")}</p> : null}
            <div className="flex gap-2">
              <Button size="sm" disabled={busy !== null || (work > 0 && !force)} onClick={() => void start(confirm.action, confirm.version)}>
                <Icon name={busy === "start" ? "Spinner" : "Play"} className="size-3.5" />
                {tr("実行する", "Run")}
              </Button>
              <Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => setConfirm(null)}>
                {tr("やめる", "Cancel")}
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            {check?.available && latest ? (
              <Button size="sm" disabled={!canStart} onClick={() => setConfirm({ action: "update", version: latest })}>
                <Icon name="ArrowReloadHorizontal" className="size-3.5" />
                {tr(`更新する（${latest}）`, `Update (${latest})`)}
              </Button>
            ) : null}
            {status?.rollbackTo ? (
              <Button size="sm" variant="outline" disabled={!canStart} onClick={() => setConfirm({ action: "rollback", version: status.rollbackTo as string })}>
                <Icon name="RotateCcw" className="size-3.5" />
                {tr(`直前のバージョン（${status.rollbackTo}）に戻す`, `Roll back to the previous version (${status.rollbackTo})`)}
              </Button>
            ) : null}
            {versions.length > 0 ? (
              <span className="flex min-w-0 max-w-full items-center gap-1 max-md:w-full">
                <select
                  aria-label={tr("インストールするバージョン", "Version to install")}
                  value={pickVersion}
                  onChange={(event) => setPickVersion(event.target.value)}
                  className={cn(
                    "h-8 min-w-0 rounded-md border border-border bg-background px-2 text-xs max-md:flex-1",
                    COARSE_POINTER_SELECT_CLASS,
                  )}
                >
                  <option value="">{tr("バージョンを選んでインストール…", "Choose a version to install…")}</option>
                  {versions.map((version) => (
                    <option key={version} value={version}>
                      {version}
                    </option>
                  ))}
                </select>
                <Button
                  size="sm"
                  variant="outline"
                  className={COARSE_POINTER_INSTALL_CLASS}
                  disabled={!canStart || pickVersion === ""}
                  onClick={() => setConfirm({ action: status?.version && pickVersion && status.version.localeCompare(pickVersion, undefined, { numeric: true }) < 0 ? "update" : "rollback", version: pickVersion })}
                >
                  {tr("入れる", "Install")}
                </Button>
              </span>
            ) : null}
            {!check?.available && !status?.rollbackTo && versions.length === 0 ? <span className="text-xs text-muted-foreground">{tr("現在実行できる操作はありません。", "Nothing to do right now.")}</span> : null}
          </div>
        )}

        {job && (running || state) ? (
          <div className="mt-3 space-y-2">
            {state ? (
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <Chip tone={state.phase === "ok" ? "ok" : state.phase === "failed" ? "bad" : state.phase === "warn" ? "warn" : "muted"}>
                  {{ running: tr("実行中", "Running"), ok: tr("完了", "Done"), warn: tr("要確認", "Needs review"), failed: tr("失敗", "Failed") }[state.phase]}
                </Chip>
                <span>
                  {state.action === "update" ? tr("更新", "Update") : tr("巻き戻し", "Roll back")} {state.from ?? "?"} → {state.to}
                </span>
                {state.finishedAt ? <span className="text-muted-foreground">{formatTime(state.finishedAt)}</span> : null}
                {state.phase === "running" && !job.running ? <span className="text-muted-foreground">{tr("確認しています…", "Checking…")}</span> : null}
              </div>
            ) : null}
            {state?.message ? <p className="text-xs text-muted-foreground">{state.message}</p> : null}
            {running || state?.phase !== "ok" ? <LogTail job={job} /> : null}
            {state && state.checks.length > 0 ? <ul className="divide-y divide-border overflow-hidden rounded-md border border-border">{state.checks.map((entry) => <CheckRow key={entry.id} check={entry} rpc={rpc} projectId={projectId} />)}</ul> : null}
          </div>
        ) : null}
      </section>

      <SdkPanel rpc={rpc} projectId={projectId} refreshKey={state?.finishedAt ?? ""} locked={running} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Managed SDKs

function SdkPanel({ rpc, projectId, refreshKey, locked }: { rpc: Rpc; projectId: string; refreshKey: string; locked: boolean }) {
  const [rows, setRows] = useState<SdkRow[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [jobs, setJobs] = useState<Record<string, UpdateJobStatus>>({});
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<{ provider: SdkRow["provider"]; action: "install" | "update" } | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const load = useCallback(() => {
    rpc.call("sdk_status", { projectId }).then(
      (result) => {
        if (!alive.current) return;
        setRows(result.providers);
        setLoadError(result.error);
      },
      (cause) => alive.current && setLoadError(errorText(cause)),
    );
  }, [rpc, projectId]);
  useEffect(load, [load, refreshKey]);

  const anyRunning = Object.values(jobs).some((job) => job.running);
  const pollAll = useCallback(async () => {
    const providers = (rows ?? []).map((row) => row.provider as "claude-sdk" | "codex" | "opencode" | "pi" | "deepseek-harness");
    const results = await Promise.all(providers.map((provider) => rpc.call("sdk_job", { projectId, provider }).then((result) => [provider, result.job] as const, () => null)));
    if (!alive.current) return;
    const next: Record<string, UpdateJobStatus> = {};
    for (const entry of results) if (entry) next[entry[0]] = entry[1];
    setJobs((previous) => {
      // A job that just finished: reload the states once.
      if (Object.values(previous).some((job) => job.running) && !Object.values(next).some((job) => job.running)) load();
      return next;
    });
  }, [rpc, projectId, rows, load]);

  // Pick up a job that was started before the page opened.
  const firstRows = rows !== null;
  useEffect(() => {
    if (firstRows) void pollAll();
    // Once rows have arrived.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [firstRows]);
  useEffect(() => {
    if (!anyRunning) return;
    const timer = setInterval(() => void pollAll(), POLL_MS);
    return () => clearInterval(timer);
  }, [anyRunning, pollAll]);

  const starting = useRef(false);
  const run = async (provider: SdkRow["provider"], action: "install" | "update") => {
    if (starting.current) return;
    starting.current = true;
    setError(null);
    try {
      const result = await rpc.call("sdk_start", { projectId, provider: provider as "pi", action });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setConfirm(null);
      if (result.job) setJobs((previous) => ({ ...previous, [provider]: result.job as UpdateJobStatus }));
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      starting.current = false;
    }
  };

  return (
    <section className="rounded-lg border border-border bg-card p-3">
      <div className="mb-2 flex flex-wrap items-center gap-x-2 gap-y-1">
        <h3 className="shrink-0 text-sm font-semibold">{tr("管理 SDK", "Managed SDKs")}</h3>
        <span className={cn(WRAP_TEXT_CLASS, "text-[11px] text-muted-foreground")}>{tr("~/.takt/<プロバイダ>/ に TAKT がインストールする SDK です。固定版は TAKT が決めます。", "SDKs that TAKT installs under ~/.takt/<provider>/. TAKT decides the pinned versions.")}</span>
        <Button size="sm" variant="ghost" className="ml-auto" onClick={load}>
          <Icon name="ArrowReloadHorizontal" className="size-3.5" />
          {tr("再読み込み", "Reload")}
        </Button>
      </div>
      {loadError ? <p className="mb-2 text-xs text-muted-foreground">{loadError}</p> : null}
      {error ? (
        <p role="alert" className="mb-2 whitespace-pre-wrap break-words text-sm text-destructive">
          {error}
        </p>
      ) : null}
      {rows === null ? (
        <p className="text-xs text-muted-foreground">{tr("読み込み中…", "Loading…")}</p>
      ) : (
        <ul className="divide-y divide-border overflow-hidden rounded-md border border-border">
          {rows.map((row) => {
            const job = jobs[row.provider];
            const action = row.state === "stale" ? "update" : row.state === "missing" ? "install" : null;
            const pending = confirm?.provider === row.provider;
            return (
              <li key={row.provider} className="px-3 py-2 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{SDK_LABEL[row.provider] ?? row.provider}</span>
                  <span className="text-muted-foreground">{row.provider}</span>
                  <Chip tone={row.state === "ready" ? "ok" : row.state === "stale" ? "warn" : "muted"}>
                    {{ ready: tr("最新（固定版と同じ）", "Up to date (matches pinned)"), stale: tr("固定版と異なる", "Differs from pinned"), missing: tr("未導入", "Not installed") }[row.state]}
                  </Chip>
                  {job?.running ? <Chip tone="muted">{job.mode}…</Chip> : null}
                  <div className="ml-auto flex items-center gap-2">
                    {action && !pending ? (
                      <Button size="sm" variant={row.state === "stale" ? "default" : "outline"} disabled={job?.running === true || anyRunning || locked} onClick={() => setConfirm({ provider: row.provider, action })}>
                        {action === "update" ? tr("更新", "Update") : tr("インストール", "Install")}
                      </Button>
                    ) : null}
                  </div>
                </div>
                {row.packages.length > 0 ? (
                  <div className="mt-1 text-[11px] text-muted-foreground">
                    {row.packages.map((entry) => (
                      <span key={entry.name} className="mr-3 inline-block">
                        {entry.name.replace(/^@[^/]+\//, "")}: {entry.installed ?? tr("なし", "none")}
                        {entry.installed !== entry.pinned ? ` → ${entry.pinned ?? "?"}` : ""}
                      </span>
                    ))}
                  </div>
                ) : null}
                {row.cause ? (
                  <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground" title={row.cause}>
                    <span className={WRAP_TEXT_CLASS}>{tr("TAKT の診断: ", "TAKT diagnosis: ")}{row.cause.split(/(?<=\.)\s/)[0]}</span>
                    <FixWithAI rpc={rpc} projectId={projectId} title={tr(`管理 SDK ${row.provider} が使えない（${row.state}）`, `Managed SDK ${row.provider} is unusable (${row.state})`)} problem={tr(`管理 SDK: ${row.provider}（状態: ${row.state}）\nTAKT の診断: ${row.cause}\n\n入っている版と固定版: ${row.packages.map((entry) => `${entry.name} ${entry.installed ?? "なし"} → ${entry.pinned ?? "?"}`).join(", ")}\n\n直し方の候補: takt install ${row.provider}（--force で入れ直し）。`, `Managed SDK: ${row.provider} (state: ${row.state})\nTAKT diagnosis: ${row.cause}\n\nInstalled vs pinned: ${row.packages.map((entry) => `${entry.name} ${entry.installed ?? "none"} → ${entry.pinned ?? "?"}`).join(", ")}\n\nSuggested fix: takt install ${row.provider} (reinstall with --force).`)} />
                  </div>
                ) : null}
                {pending && confirm ? (
                  <div className="mt-2 rounded-md border border-border bg-muted/40 p-2">
                    <div className="mb-1.5">
                      {lang() === "ja" ? <><code>takt {confirm.action} {row.provider}</code> を実行します{row.sizeMb && confirm.action === "install" ? `（約 ${row.sizeMb} MB をダウンロード）` : ""}。</> : <>Runs <code>takt {confirm.action} {row.provider}</code>{row.sizeMb && confirm.action === "install" ? ` (downloads about ${row.sizeMb} MB)` : ""}.</>}
                    </div>
                    <div className="flex gap-2">
                      <Button size="sm" onClick={() => void run(row.provider, confirm.action)}>
                        {tr("実行する", "Run")}
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => setConfirm(null)}>
                        {tr("やめる", "Cancel")}
                      </Button>
                    </div>
                  </div>
                ) : null}
                {job && (job.running || job.exitCode !== null) && job.tail.length > 1 ? (
                  <div className="mt-2 space-y-1">
                    {!job.running ? <div className={job.exitCode === 0 ? "text-primary" : "text-destructive"}>{job.exitCode === 0 ? tr("完了しました", "Done") : tr(`失敗しました（終了コード ${job.exitCode}）`, `Failed (exit code ${job.exitCode})`)}</div> : null}
                    <LogTail job={job} />
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/** A small banner for the top of Settings: shown only when an update is waiting or a job is going. */
export function UpdateBanner({ rpc, projectId, onOpen }: { rpc: Rpc; projectId: string; onOpen: () => void }) {
  const [info, setInfo] = useState<{ available: boolean; installed: string | null; latest: string | null } | null>(null);
  useEffect(() => {
    rpc.call("update_badge", { projectId }).then(setInfo, () => undefined);
  }, [rpc, projectId]);
  if (!info?.available) return null;
  return (
    <button
      type="button"
      onClick={onOpen}
      className="flex w-full items-center gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-left text-sm text-amber-800 hover:bg-amber-500/15 dark:text-amber-300"
    >
      <Icon name="ArrowReloadHorizontal" className="size-4 shrink-0" />
      <span>
        {tr(`TAKT ${info.latest} に更新できます（現在は ${info.installed}）`, `TAKT ${info.latest} is available (currently ${info.installed})`)}
      </span>
      <span className="ml-auto text-xs underline">{tr("更新タブを開く", "Open the Updates tab")}</span>
    </button>
  );
}
