// The Manager tab: goals (list → detail), the manager runtime, and PR flows.
import { useEffect, useState } from "react";
import { useBbNavigate } from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { ErrorLine, type Rpc } from "../../lib/ui";
import { useAgentChat } from "../director/ui";
import type { DirectorManager } from "../director/contract";
import { GoalsPanel } from "./goals-ui";
import { SubTabs } from "./parts";
import { PrPanel } from "./pr-ui";
import { RuntimePanel } from "./runtime-ui";

export function ManagerTab({ rpc, projectId, refreshKey, onChat }: { rpc: Rpc; projectId: string; refreshKey: number; onChat: (prompt: string, title: string) => void }) {
  const [section, setSection] = useState<"goals" | "runtime" | "prs">("goals");
  const navigate = useBbNavigate();
  const chat = useAgentChat(rpc);
  // A manager is per repository or per workspace (several repositories): find the one covering this checkout.
  const [manager, setManager] = useState<DirectorManager | null | undefined>(undefined);
  useEffect(() => {
    let cancelled = false;
    Promise.all([rpc.call("projects_list"), rpc.call("director_overview", { projectId })]).then(
      ([projects, overview]) => {
        if (cancelled) return;
        const root = projects.projects.find((project) => project.id === projectId)?.root ?? "";
        const name = root.split("/").filter(Boolean).at(-1);
        setManager(
          overview.managers.find((candidate) => !candidate.id.startsWith("unmanaged:") && candidate.repositoryDirectories.includes(root)) ??
            overview.managers.find((candidate) => !candidate.id.startsWith("unmanaged:") && candidate.repositoryDirectories.some((directory) => directory.endsWith(`/${name}`))) ??
            null,
        );
      },
      () => !cancelled && setManager(null),
    );
    return () => {
      cancelled = true;
    };
  }, [rpc, projectId]);
  const who =
    manager === undefined
      ? "このリポジトリのマネージャーを確認しています…"
      : manager === null
        ? "このリポジトリにはまだマネージャーがいません。話しかけると、このリポジトリのマネージャーとして始まります。"
        : manager.kind === "workspace"
          ? `このリポジトリは、ワークスペース「${manager.name}」のマネージャーが担当しています（${manager.repositoryDirectories.length} リポジトリ: ${manager.repositoryDirectories.map((directory) => directory.split("/").filter(Boolean).at(-1)).join("、")}）。`
          : "このリポジトリのマネージャーです。";
  return (
    <>
      <div className="mb-3 flex flex-wrap items-center gap-2 rounded-lg border border-border bg-card px-3 py-2 text-sm">
        <Icon name="Bot" className="size-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 text-muted-foreground">
          {who} マネージャーに頼むとほかのリポジトリも担当できます（ワークスペース）。すべてのマネージャーをまとめるのはディレクターです。
        </span>
        <Button size="sm" variant="outline" onClick={() => chat.open("manager", projectId, manager ? { managerId: manager.id, name: manager.name } : {})}>
          <Icon name="MessageSquare" className="size-3.5" />
          マネージャーと話す
        </Button>
        <Button size="sm" variant="ghost" onClick={() => navigate.toPluginPanel("takt", { subPath: "all" })}>
          ディレクター
        </Button>
      </div>
      <ErrorLine error={chat.error} />
      <SubTabs
        value={section}
        onChange={setSection}
        items={[
          { id: "goals", label: "ゴール" },
          { id: "runtime", label: "マネージャーの実行" },
          { id: "prs", label: "PR（merge / caccia）" },
        ]}
      />
      <div className="mt-3">
        {section === "goals" ? <GoalsPanel rpc={rpc} projectId={projectId} refreshKey={refreshKey} onChat={onChat} /> : null}
        {section === "runtime" ? <RuntimePanel rpc={rpc} projectId={projectId} refreshKey={refreshKey} /> : null}
        {section === "prs" ? <PrPanel rpc={rpc} projectId={projectId} refreshKey={refreshKey} /> : null}
      </div>
    </>
  );
}
