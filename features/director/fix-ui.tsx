// 「AIで直す」: at the right end of a problem the page shows. It opens an
// ordinary bb thread in the project with the project's default agent
// (runtime.yaml provider.defaults), given the problem to investigate and fix.
import { useRef, useState } from "react";
import { useBbNavigate } from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import { errorText, type Rpc } from "../../lib/ui";
import { tr } from "../../lib/i18n";

export function FixWithAI({
  rpc,
  projectId,
  title,
  problem,
  cwd,
  className,
}: {
  rpc: Rpc;
  projectId: string | null | undefined;
  /** One line: what is wrong. */
  title: string;
  /** What the page knows about it: messages, paths, versions, the failing check. */
  problem: string;
  /** Where to work, when not the project's checkout (a task's worktree). */
  cwd?: string | null;
  className?: string;
}) {
  const navigate = useBbNavigate();
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const [agent, setAgent] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (!projectId) return null;
  const loadAgent = () => {
    if (agent !== null) return;
    rpc.call("fix_agent", { projectId, ...(cwd ? { cwd } : {}) }).then((result) => setAgent(result.label), () => undefined);
  };
  const run = async () => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError(null);
    try {
      const result = await rpc.call("fix_with_ai", { projectId, ...(cwd ? { cwd } : {}), title: title.slice(0, 200), problem: problem.slice(0, 20_000) });
      navigate.toThread(result.threadId);
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      running.current = false;
      setBusy(false);
    }
  };
  return (
    <span className={cn("ml-auto inline-flex shrink-0 items-center gap-1.5", className)} title={agent ? tr(`${agent} で直すスレッドを開きます`, `Opens a thread to fix this with ${agent}`) : tr("runtime.yaml の既定のエージェントで直すスレッドを開きます", "Opens a thread to fix this with the default agent from runtime.yaml")}>
      {error ? <span className="min-w-0 max-w-[min(16rem,45vw)] truncate text-[11px] text-destructive" title={error}>{error}</span> : null}
      <Button
        size="sm"
        variant="outline"
        className="h-6 px-2 text-xs"
        disabled={busy}
        onMouseEnter={loadAgent}
        onFocus={loadAgent}
        onClick={() => void run()}
      >
        <Icon name={busy ? "Spinner" : "Bot"} className={cn("size-3", busy && "animate-spin")} />
        {tr("AIで直す", "Fix with AI")}
      </Button>
    </span>
  );
}
