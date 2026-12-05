// Manager runtime: the manager daemon, and the manager / director TUIs in bb's terminal panel.
import { useCallback, useEffect, useRef, useState } from "react";
import { useBbNavigate, useSdk } from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import type { DaemonStatus } from "./contract";
import { ErrorLine, errorText, formatTime, Section, useAction, type Rpc } from "../../lib/ui";
import { Chip, ConfirmButton, JobLog } from "./parts";
import { tr } from "../../lib/i18n";
import { lang } from "../../lib/lang";

/**
 * Open `takt <subcommand>` in bb's terminal panel, scoped to the project
 * checkout on its machine. An already running terminal with the same title is
 * reused, so a second click shows the same conversation.
 */
export function useOpenTerminal(rpc: Rpc, projectId: string) {
  const sdk = useSdk();
  const navigate = useBbNavigate();
  return useCallback(
    /** `start`: a command line without a shell (argv), a line for the shell ({ command }), or the shell itself ("shell"). */
    async (title: string, start: string[] | { command: string } | "shell") => {
      const { projects } = await rpc.call("projects_list");
      const project = projects.find((candidate) => candidate.id === projectId);
      if (!project) throw new Error(tr("プロジェクトのチェックアウトが見つかりません", "Project checkout not found"));
      // Another computer's project: its terminal opens on that computer's machine in this bb, when it joined this bb.
      if (!project.hostId) {
        throw new Error(tr(`${project.machine ?? "このコンピューター"} はこの bb のマシンではないため、ターミナルを開けません`, `${project.machine ?? "That computer"} is not a machine of this bb, so its terminal cannot open here`));
      }
      const scope = { kind: "host_path" as const, hostId: project.hostId, cwd: project.root };
      const { sessions } = await sdk.terminals.list({ scope });
      const existing = sessions.find((session) => session.title === title && (session.status === "running" || session.status === "starting"));
      const terminalId = existing?.id ?? (await sdk.terminals.create({ cols: 120, rows: 32, scope, start: start === "shell" ? { mode: "shell" as const } : Array.isArray(start) ? { mode: "argv" as const, argv: start } : { mode: "command" as const, command: start.command }, title })).id;
      const opened = await navigate.experimental_openTerminal({ terminalId });
      if (!opened) throw new Error(tr("ターミナルを開けませんでした", "Could not open the terminal"));
    },
    [rpc, projectId, sdk, navigate],
  );
}

function TuiCard({ title, command, description, cost, busy, onOpen }: { title: string; command: string; description: string; cost: string; busy: boolean; onOpen: () => void }) {
  return (
    <li className="rounded-lg border border-border bg-card p-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">{title}</span>
        <code className="text-xs text-muted-foreground">{command}</code>
        <Chip tone="warn">{tr("AI を使います", "Uses AI")}</Chip>
      </div>
      <p className="mt-1 text-xs text-muted-foreground">{description}</p>
      <p className="mt-1 text-[11px] text-muted-foreground">{cost}</p>
      <div className="mt-2">
        <Button size="sm" variant="outline" disabled={busy} onClick={onOpen}>
          <Icon name="Terminal" className="size-3.5" />
          {tr("ターミナルで開く", "Open in terminal")}
        </Button>
      </div>
    </li>
  );
}

export function RuntimePanel({ rpc, projectId, refreshKey }: { rpc: Rpc; projectId: string; refreshKey: number }) {
  const [status, setStatus] = useState<DaemonStatus | null>(null);
  const [output, setOutput] = useState<string | null>(null);
  const action = useAction();
  const openTerminal = useOpenTerminal(rpc, projectId);

  // A status poll sent before a start/stop finished must not overwrite the newer status.
  const statusSeq = useRef(0);
  const load = useCallback(() => {
    const seq = statusSeq.current;
    rpc.call("daemon_status", { projectId }).then(
      (value) => seq === statusSeq.current && setStatus(value),
      (cause) => seq === statusSeq.current && action.setError(errorText(cause)),
    );
  }, [rpc, projectId, action.setError]);
  useEffect(() => {
    load();
    const timer = window.setInterval(load, 5000);
    return () => window.clearInterval(timer);
  }, [load, refreshKey]);

  const start = () =>
    action.run("start", async () => {
      setOutput(null);
      statusSeq.current++;
      const started = await rpc.call("daemon_start", { projectId });
      statusSeq.current++;
      setStatus(started);
    });
  const stop = () =>
    action.run("stop", async () => {
      statusSeq.current++;
      const result = await rpc.call("daemon_stop", { projectId });
      statusSeq.current++;
      setStatus(result.status);
      setOutput(result.output === "" ? null : result.output);
    });
  const open = (title: string, argv: string[]) => action.run(title, () => openTerminal(title, argv));

  return (
    <>
      <Section title="manager daemon">
        <div className="rounded-lg border border-border bg-card p-3 text-sm">
          <p className="text-xs text-muted-foreground">
            {tr("daemon は、マネージャーの会話・イベント・巡回を担うバックグラウンドプロセスです（マシンに1つ）。", "The daemon is a background process that handles the manager's conversations, events and patrols (one per machine). ")}
            {lang() === "ja" ? (
              <><code>takt manager</code> を開くと自動で起動し、使われなくなると停止します。常駐にすると、画面を閉じてもゴールの作業を続けます。</>
            ) : (
              <>It starts automatically when you open <code>takt manager</code> and stops when no longer used. Make it resident and it keeps working on goals even after you close the screen.</>
            )}
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            {status === null ? (
              <span className="text-xs text-muted-foreground">{tr("読み込み中…", "Loading…")}</span>
            ) : status.running ? (
              <>
                <Chip tone="ok">{tr("動作中", "Running")}</Chip>
                <Chip>{status.resident ? tr("常駐", "Resident") : tr("自動（使われなくなると停止）", "Auto (stops when unused)")}</Chip>
                <span className="text-xs text-muted-foreground">
                  pid {status.pid}
                  {status.version ? ` · v${status.version}` : ""}
                  {status.startedAt ? tr(` · ${formatTime(status.startedAt)} から`, ` · since ${formatTime(status.startedAt)}`) : ""}
                </span>
              </>
            ) : (
              <Chip>{tr("停止中", "Stopped")}</Chip>
            )}
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            {status && !status.running ? (
              <Button size="sm" disabled={action.busy !== null} onClick={start}>
                <Icon name="Play" className="size-3.5" />
                {tr("常駐で起動", "Start as resident")}
              </Button>
            ) : null}
            {status?.running && !status.resident ? (
              <ConfirmButton
                label={tr("常駐にする（再起動）", "Make resident (restart)")}
                icon="ArrowReloadHorizontal"
                prompt={tr("現在の daemon を停止し、常駐モードで起動し直します。マネージャーの会話は daemon が保存しているため、再起動後も続きます。", "This stops the current daemon and starts it again in resident mode. The manager's conversations are saved by the daemon, so they continue after the restart.")}
                disabled={action.busy !== null}
                onConfirm={() =>
                  void action.run("restart", async () => {
                    statusSeq.current++;
                    await rpc.call("daemon_stop", { projectId });
                    const restarted = await rpc.call("daemon_start", { projectId });
                    statusSeq.current++;
                    setStatus(restarted);
                  })
                }
              />
            ) : null}
            {status?.running ? (
              <ConfirmButton
                label={tr("停止", "Stop")}
                icon="Square"
                variant="destructive"
                prompt={tr("daemon を停止します。実行中のマネージャーの処理は中断され、次回の起動時に再開されます。タスクを実行中の takt run は停止しません。", "This stops the daemon. Any manager work in progress is interrupted and resumes the next time it starts. A takt run that is executing a task is not stopped.")}
                confirmLabel={tr("停止する", "Stop")}
                disabled={action.busy !== null}
                onConfirm={stop}
              />
            ) : null}
          </div>
          <ErrorLine error={action.error} />
          {output ? <p className="mt-2 whitespace-pre-wrap break-words text-xs text-muted-foreground">{output}</p> : null}
          {status && status.log.length > 0 ? (
            <details className="mt-2">
              <summary className="cursor-pointer text-xs text-muted-foreground">{tr("起動ログ", "Startup log")}</summary>
              <JobLog lines={status.log} />
            </details>
          ) : null}
        </div>
      </Section>

      <Section title={tr("会話を開く", "Open a conversation")}>
        <ul className="space-y-2">
          <TuiCard
            title="manager"
            command="takt manager"
            description={tr("このプロジェクトのゴールを担当する対話役です。相談してゴールを作り（/make-goal）、タスクの投入・確認・統合まで進めます。", "The conversational agent in charge of this project's goals. Talk to it to create goals (/make-goal), and it carries on through queueing, checking and merging tasks.")}
            cost={tr("会話やイベントのたびに AI を呼び出し、タスクを自動で実行します（プロバイダの利用料がかかります）。実験的な機能です。", "Calls AI on every conversation and event and runs tasks automatically (provider usage fees apply). Experimental.")}
            busy={action.busy !== null}
            onOpen={() => void open("takt manager", ["takt", "manager"])}
          />
          <TuiCard
            title="director"
            command="takt director"
            description={tr("すべてのマネージャーのゴールと未回答の質問を見渡す、上位の対話役です。あなたの確認が必要なゴールを知らせ、依頼を各マネージャーに伝えます。", "The higher-level conversational agent that oversees every manager's goals and unanswered questions. It tells you which goals need your attention and passes your requests on to each manager.")}
            cost={tr("会話のたびに AI を呼び出します（時間の経過だけでは動きません）。実験的な機能です。", "Calls AI on every conversation (it does not act just because time passes). Experimental.")}
            busy={action.busy !== null}
            onOpen={() => void open("takt director", ["takt", "director"])}
          />
        </ul>
        <p className="mt-2 text-[11px] text-muted-foreground">{tr("bb のターミナルパネルに、プロジェクトのチェックアウトで開きます。もう一度押すと同じ会話に戻ります。", "Opens in bb's terminal panel, in the project checkout. Click again to return to the same conversation.")}</p>
      </Section>
    </>
  );
}
