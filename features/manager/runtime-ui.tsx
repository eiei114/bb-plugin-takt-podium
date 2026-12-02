// Manager runtime: the manager daemon, and the manager / director TUIs in bb's terminal panel.
import { useCallback, useEffect, useRef, useState } from "react";
import { useBbNavigate, useSdk } from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import type { DaemonStatus } from "./contract";
import { ErrorLine, errorText, formatTime, Section, useAction, type Rpc } from "../../lib/ui";
import { Chip, ConfirmButton, JobLog } from "./parts";

/**
 * Open `takt <subcommand>` in bb's terminal panel, scoped to the project
 * checkout on its machine. An already running terminal with the same title is
 * reused, so a second click shows the same conversation.
 */
export function useOpenTerminal(rpc: Rpc, projectId: string) {
  const sdk = useSdk();
  const navigate = useBbNavigate();
  return useCallback(
    async (title: string, argv: string[]) => {
      const { projects } = await rpc.call("projects_list");
      const project = projects.find((candidate) => candidate.id === projectId);
      if (!project) throw new Error("プロジェクトのチェックアウトが見つかりません");
      const scope = { kind: "host_path" as const, hostId: project.hostId, cwd: project.root };
      const { sessions } = await sdk.terminals.list({ scope });
      const existing = sessions.find((session) => session.title === title && (session.status === "running" || session.status === "starting"));
      const terminalId = existing?.id ?? (await sdk.terminals.create({ cols: 120, rows: 32, scope, start: { mode: "argv", argv }, title })).id;
      const opened = await navigate.experimental_openTerminal({ terminalId });
      if (!opened) throw new Error("ターミナルを開けませんでした");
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
        <Chip tone="warn">AI を使います</Chip>
      </div>
      <p className="mt-1 text-xs text-muted-foreground">{description}</p>
      <p className="mt-1 text-[11px] text-muted-foreground">{cost}</p>
      <div className="mt-2">
        <Button size="sm" variant="outline" disabled={busy} onClick={onOpen}>
          <Icon name="Terminal" className="size-3.5" />
          ターミナルで開く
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
            daemon は、マネージャーの会話・イベント・巡回を担うバックグラウンドプロセスです（マシンに1つ）。<code>takt manager</code> を開くと自動で起動し、使われなくなると停止します。常駐にすると、画面を閉じてもゴールの作業を続けます。
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            {status === null ? (
              <span className="text-xs text-muted-foreground">読み込み中…</span>
            ) : status.running ? (
              <>
                <Chip tone="ok">動作中</Chip>
                <Chip>{status.resident ? "常駐" : "自動（使われなくなると停止）"}</Chip>
                <span className="text-xs text-muted-foreground">
                  pid {status.pid}
                  {status.version ? ` · v${status.version}` : ""}
                  {status.startedAt ? ` · ${formatTime(status.startedAt)} から` : ""}
                </span>
              </>
            ) : (
              <Chip>停止中</Chip>
            )}
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            {status && !status.running ? (
              <Button size="sm" disabled={action.busy !== null} onClick={start}>
                <Icon name="Play" className="size-3.5" />
                常駐で起動
              </Button>
            ) : null}
            {status?.running && !status.resident ? (
              <ConfirmButton
                label="常駐にする（再起動）"
                icon="ArrowReloadHorizontal"
                prompt="現在の daemon を停止し、常駐モードで起動し直します。マネージャーの会話は daemon が保存しているため、再起動後も続きます。"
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
                label="停止"
                icon="Square"
                variant="destructive"
                prompt="daemon を停止します。実行中のマネージャーの処理は中断され、次回の起動時に再開されます。タスクを実行中の takt run は停止しません。"
                confirmLabel="停止する"
                disabled={action.busy !== null}
                onConfirm={stop}
              />
            ) : null}
          </div>
          <ErrorLine error={action.error} />
          {output ? <p className="mt-2 whitespace-pre-wrap text-xs text-muted-foreground">{output}</p> : null}
          {status && status.log.length > 0 ? (
            <details className="mt-2">
              <summary className="cursor-pointer text-xs text-muted-foreground">起動ログ</summary>
              <JobLog lines={status.log} />
            </details>
          ) : null}
        </div>
      </Section>

      <Section title="会話を開く">
        <ul className="space-y-2">
          <TuiCard
            title="manager"
            command="takt manager"
            description="このプロジェクトのゴールを担当する対話役です。相談してゴールを作り（/make-goal）、タスクの投入・確認・統合まで進めます。"
            cost="会話やイベントのたびに AI を呼び出し、タスクを自動で実行します（プロバイダの利用料がかかります）。実験的な機能です。"
            busy={action.busy !== null}
            onOpen={() => void open("takt manager", ["takt", "manager"])}
          />
          <TuiCard
            title="director"
            command="takt director"
            description="すべてのマネージャーのゴールと未回答の質問を見渡す、上位の対話役です。あなたの確認が必要なゴールを知らせ、依頼を各マネージャーに伝えます。"
            cost="会話のたびに AI を呼び出します（時間の経過だけでは動きません）。実験的な機能です。"
            busy={action.busy !== null}
            onOpen={() => void open("takt director", ["takt", "director"])}
          />
        </ul>
        <p className="mt-2 text-[11px] text-muted-foreground">bb のターミナルパネルに、プロジェクトのチェックアウトで開きます。もう一度押すと同じ会話に戻ります。</p>
      </Section>
    </>
  );
}
