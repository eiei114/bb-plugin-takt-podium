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
import { errorText, formatTime } from "../../lib/ui";
import type { Rpc } from "../../lib/ui";
import type { Changelog, SdkRow, UpdateCheck, UpdateCheckResult, UpdateJobStatus, UpdateState, UpdateStatus } from "./contract";
import { FixWithAI } from "../director/fix-ui";

const POLL_MS = 2000;
const VIA_LABEL: Record<string, string> = { npm: "npm", mise: "mise", plugin: "プラグイン", other: "その他" };
const SDK_LABEL: Record<string, string> = {
  "claude-sdk": "Claude Agent SDK",
  codex: "Codex SDK",
  opencode: "OpenCode",
  pi: "Pi",
  "deepseek-harness": "DeepSeek Harness",
};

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
        <FixWithAI rpc={rpc} projectId={projectId} title={`TAKT の確認「${check.label}」が${check.status === "fail" ? "失敗" : "警告"}`} problem={`確認: ${check.label}（${check.status}）\n${check.detail ?? ""}`} />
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
    <pre ref={ref} className="max-h-48 overflow-auto whitespace-pre-wrap rounded bg-muted/60 p-2 font-mono text-[11px] leading-relaxed">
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
        PATH 上の takt / takt-mcp / takt-acp（{status.installs.length} 件）
        {stray.length > 0 ? <span className="ml-1 text-amber-600 dark:text-amber-400">別のバージョンが {stray.length} 件</span> : null}
      </button>
      {open ? (
        <ul className="mt-1.5 divide-y divide-border overflow-hidden rounded-md border border-border text-xs">
          {status.installs.map((install) => (
            <li key={`${install.command}:${install.path}`} className="flex flex-wrap items-center gap-x-2 gap-y-0.5 px-2.5 py-1.5">
              <span className="font-medium">{install.command}</span>
              {install.version ? <Chip tone="muted">{install.version}</Chip> : null}
              <Chip tone="muted">{VIA_LABEL[install.via] ?? install.via}</Chip>
              {install.active ? <Chip tone="ok">使用中</Chip> : null}
              {stray.includes(install) ? (
                <>
                  <Chip tone="warn">使用中（{activeVersion(install.command)}）と別のバージョン</Chip>
                  <FixWithAI
                    rpc={rpc}
                    projectId={projectId}
                    title={`PATH に別のバージョンの ${install.command}（${install.version}）がある`}
                    problem={[`使用中: ${install.command} ${activeVersion(install.command)}`, `別のもの: ${install.command} ${install.version}（${VIA_LABEL[install.via] ?? install.via}）`, `パス: ${install.path}${install.realPath && install.realPath !== install.path ? ` → ${install.realPath}` : ""}`, install.note ? `メモ: ${install.note}` : "", "", "PATH 上の takt / takt-mcp / takt-acp（bb のホストの PATH）:", ...status.installs.map((entry) => `- ${entry.command} ${entry.version ?? "?"} ${entry.path}${entry.active ? "（使用中）" : ""}`), "", "使わない方を片付けるか、使う方に揃えてください。アンインストールする前に確認してください。"].join("\n")}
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
      <p className="mt-1 text-[11px] text-muted-foreground">bb のホストが使う PATH で探しています。ターミナルの PATH とは異なる場合があります。</p>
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
            互換性に関わる変更（BREAKING）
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
                    あなたの設定に関係しそうです: {entry.affects.join(" / ")}
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">互換性を壊す変更（BREAKING）はありません。</p>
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
          GitHub の変更履歴を開く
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
          <h2 className="text-sm font-semibold">TAKT 本体</h2>
          {status?.version ? <Chip tone="muted">インストール済み {status.version}</Chip> : null}
          {check?.latest ? <Chip tone="muted">最新 {check.latest}</Chip> : null}
          {check?.available ? <Chip tone="warn">更新があります</Chip> : check?.latest && check.installed ? <Chip tone="ok">最新です</Chip> : null}
          <div className="ml-auto flex items-center gap-2">
            {check?.checkedAt ? <span className="text-[11px] text-muted-foreground">確認: {formatTime(check.checkedAt)}</span> : null}
            <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => void refresh()}>
              <Icon name={busy === "refresh" ? "Spinner" : "ArrowReloadHorizontal"} className="size-3.5" />
              再確認
            </Button>
          </div>
        </div>

        {status ? (
          <div className="mt-2 space-y-2 text-xs">
            <div className="text-muted-foreground">
              使用中の takt: <span className="break-all text-foreground">{status.binary ?? "見つかりません"}</span>
              {status.root ? <span className="break-all"> → {status.root}</span> : null}
            </div>
            {status.warnings.map((warning) => (
              <div key={warning} className="flex items-start gap-1.5 rounded-md bg-amber-500/10 px-2 py-1.5 text-amber-800 dark:text-amber-300">
                <Icon name="AlertTriangle" className="mt-0.5 size-3.5 shrink-0" />
                <span>{warning}</span>
              </div>
            ))}
            <Installs status={status} rpc={rpc} projectId={projectId} />
          </div>
        ) : (
          <p className="mt-2 text-xs text-muted-foreground">読み込み中…</p>
        )}
        {check?.error ? <p className="mt-2 text-xs text-muted-foreground">{check.error}</p> : null}
        {error ? (
          <p role="alert" className="mt-2 whitespace-pre-wrap text-sm text-destructive">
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
            変更点（{installed} → {latest}）{changelog.lang === "ja" ? "" : "・英語"}
          </h3>
          {changelog.error ? <p className="text-xs text-muted-foreground">{changelog.error}</p> : <ChangelogView log={changelog} />}
        </section>
      ) : null}

      {/* Update, rollback */}
      <section className="rounded-lg border border-border bg-card p-3">
        <h3 className="mb-2 text-sm font-semibold">更新と巻き戻し</h3>
        {status?.cannotUpdate ? (
          <p className="text-xs text-muted-foreground">
            <Icon name="Info" className="mr-1 inline size-3.5" />
            {status.cannotUpdate}
          </p>
        ) : null}
        {work > 0 && !running ? (
          <div className="mb-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-2 text-xs text-amber-800 dark:text-amber-300">
            <div className="mb-1 font-medium">実行中の作業があります。終わってから更新することをおすすめします。</div>
            <ul className="list-disc pl-5">
              {status?.activeWork.runners.map((entry) => <li key={entry}>{entry}</li>)}
              {status?.activeWork.tasks.map((entry) => <li key={entry}>タスク: {entry}</li>)}
            </ul>
            <label className="mt-1.5 flex items-center gap-1.5">
              <input type="checkbox" checked={force} onChange={(event) => setForce(event.target.checked)} />
              実行中でも更新する
            </label>
          </div>
        ) : null}

        {confirm ? (
          <div className="rounded-md border border-border bg-muted/40 p-2.5 text-xs">
            <div className="mb-1 font-medium">
              {confirm.action === "update" ? `TAKT を ${confirm.version} に更新します` : `TAKT を ${confirm.version} に戻します`}
            </div>
            <ol className="mb-2 list-decimal space-y-0.5 pl-5 text-muted-foreground">
              <li>
                <code>npm install -g takt@{confirm.version}</code>（{status?.prefix}）
              </li>
              <li>
                <code>takt update</code> で、導入済みの管理 SDK をそのバージョンの固定版に合わせる
              </li>
              <li>takt --version、runtime.yaml / config.yaml の検証、takt-acp-bb の自己診断を確認し、takt-mcp を再起動する</li>
            </ol>
            {confirm.action === "update" && status?.version ? (
              <p className="mb-2 text-muted-foreground">問題があれば {status.version} に戻せます。</p>
            ) : null}
            {work > 0 && !force ? <p className="mb-2 text-destructive">実行中の作業があるため、上の「実行中でも更新する」を選ぶまで開始できません。</p> : null}
            <div className="flex gap-2">
              <Button size="sm" disabled={busy !== null || (work > 0 && !force)} onClick={() => void start(confirm.action, confirm.version)}>
                <Icon name={busy === "start" ? "Spinner" : "Play"} className="size-3.5" />
                実行する
              </Button>
              <Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => setConfirm(null)}>
                やめる
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            {check?.available && latest ? (
              <Button size="sm" disabled={!canStart} onClick={() => setConfirm({ action: "update", version: latest })}>
                <Icon name="ArrowReloadHorizontal" className="size-3.5" />
                更新する（{latest}）
              </Button>
            ) : null}
            {status?.rollbackTo ? (
              <Button size="sm" variant="outline" disabled={!canStart} onClick={() => setConfirm({ action: "rollback", version: status.rollbackTo as string })}>
                <Icon name="RotateCcw" className="size-3.5" />
                直前のバージョン（{status.rollbackTo}）に戻す
              </Button>
            ) : null}
            {versions.length > 0 ? (
              <span className="flex items-center gap-1">
                <select
                  aria-label="インストールするバージョン"
                  value={pickVersion}
                  onChange={(event) => setPickVersion(event.target.value)}
                  className="h-8 rounded-md border border-border bg-background px-2 text-xs"
                >
                  <option value="">バージョンを選んでインストール…</option>
                  {versions.map((version) => (
                    <option key={version} value={version}>
                      {version}
                    </option>
                  ))}
                </select>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!canStart || pickVersion === ""}
                  onClick={() => setConfirm({ action: status?.version && pickVersion && status.version.localeCompare(pickVersion, undefined, { numeric: true }) < 0 ? "update" : "rollback", version: pickVersion })}
                >
                  入れる
                </Button>
              </span>
            ) : null}
            {!check?.available && !status?.rollbackTo && versions.length === 0 ? <span className="text-xs text-muted-foreground">現在実行できる操作はありません。</span> : null}
          </div>
        )}

        {job && (running || state) ? (
          <div className="mt-3 space-y-2">
            {state ? (
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <Chip tone={state.phase === "ok" ? "ok" : state.phase === "failed" ? "bad" : state.phase === "warn" ? "warn" : "muted"}>
                  {{ running: "実行中", ok: "完了", warn: "要確認", failed: "失敗" }[state.phase]}
                </Chip>
                <span>
                  {state.action === "update" ? "更新" : "巻き戻し"} {state.from ?? "?"} → {state.to}
                </span>
                {state.finishedAt ? <span className="text-muted-foreground">{formatTime(state.finishedAt)}</span> : null}
                {state.phase === "running" && !job.running ? <span className="text-muted-foreground">確認しています…</span> : null}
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
      <div className="mb-2 flex items-center gap-2">
        <h3 className="text-sm font-semibold">管理 SDK</h3>
        <span className="text-[11px] text-muted-foreground">~/.takt/&lt;プロバイダ&gt;/ に TAKT がインストールする SDK です。固定版は TAKT が決めます。</span>
        <Button size="sm" variant="ghost" className="ml-auto" onClick={load}>
          <Icon name="ArrowReloadHorizontal" className="size-3.5" />
          再読み込み
        </Button>
      </div>
      {loadError ? <p className="mb-2 text-xs text-muted-foreground">{loadError}</p> : null}
      {error ? (
        <p role="alert" className="mb-2 whitespace-pre-wrap text-sm text-destructive">
          {error}
        </p>
      ) : null}
      {rows === null ? (
        <p className="text-xs text-muted-foreground">読み込み中…</p>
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
                    {{ ready: "最新（固定版と同じ）", stale: "固定版と異なる", missing: "未導入" }[row.state]}
                  </Chip>
                  {job?.running ? <Chip tone="muted">{job.mode}…</Chip> : null}
                  <div className="ml-auto flex items-center gap-2">
                    {action && !pending ? (
                      <Button size="sm" variant={row.state === "stale" ? "default" : "outline"} disabled={job?.running === true || anyRunning || locked} onClick={() => setConfirm({ provider: row.provider, action })}>
                        {action === "update" ? "更新" : "インストール"}
                      </Button>
                    ) : null}
                  </div>
                </div>
                {row.packages.length > 0 ? (
                  <div className="mt-1 text-[11px] text-muted-foreground">
                    {row.packages.map((entry) => (
                      <span key={entry.name} className="mr-3 inline-block">
                        {entry.name.replace(/^@[^/]+\//, "")}: {entry.installed ?? "なし"}
                        {entry.installed !== entry.pinned ? ` → ${entry.pinned ?? "?"}` : ""}
                      </span>
                    ))}
                  </div>
                ) : null}
                {row.cause ? (
                  <div className="mt-1 flex items-center gap-2 text-[11px] text-muted-foreground" title={row.cause}>
                    <span className="min-w-0 flex-1">TAKT の診断: {row.cause.split(/(?<=\.)\s/)[0]}</span>
                    <FixWithAI rpc={rpc} projectId={projectId} title={`管理 SDK ${row.provider} が使えない（${row.state}）`} problem={`管理 SDK: ${row.provider}（状態: ${row.state}）\nTAKT の診断: ${row.cause}\n\n入っている版と固定版: ${row.packages.map((entry) => `${entry.name} ${entry.installed ?? "なし"} → ${entry.pinned ?? "?"}`).join(", ")}\n\n直し方の候補: takt install ${row.provider}（--force で入れ直し）。`} />
                  </div>
                ) : null}
                {pending && confirm ? (
                  <div className="mt-2 rounded-md border border-border bg-muted/40 p-2">
                    <div className="mb-1.5">
                      <code>takt {confirm.action} {row.provider}</code> を実行します{row.sizeMb && confirm.action === "install" ? `（約 ${row.sizeMb} MB をダウンロード）` : ""}。
                    </div>
                    <div className="flex gap-2">
                      <Button size="sm" onClick={() => void run(row.provider, confirm.action)}>
                        実行する
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => setConfirm(null)}>
                        やめる
                      </Button>
                    </div>
                  </div>
                ) : null}
                {job && (job.running || job.exitCode !== null) && job.tail.length > 1 ? (
                  <div className="mt-2 space-y-1">
                    {!job.running ? <div className={job.exitCode === 0 ? "text-primary" : "text-destructive"}>{job.exitCode === 0 ? "完了しました" : `失敗しました（終了コード ${job.exitCode}）`}</div> : null}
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
        TAKT {info.latest} に更新できます（現在は {info.installed}）
      </span>
      <span className="ml-auto text-xs underline">更新タブを開く</span>
    </button>
  );
}
