// Small UI pieces shared by the task detail panels.
import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { Markdown } from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import { Select, str, type Json, type Rpc } from "../../lib/ui";
import { callTakt } from "../../lib/ui";
import type { TaskResult } from "./contract";
import { tr } from "../../lib/i18n";

/** A labelled row of buttons; the label says what the group does. */
export function ActionGroup({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="mt-3 first:mt-0">
      <div className="mb-1 flex flex-wrap items-baseline gap-x-2">
        <span className="shrink-0 text-xs font-medium text-muted-foreground">{label}</span>
        {hint ? <span className="text-[11px] text-muted-foreground/80">{hint}</span> : null}
      </div>
      <div className="flex flex-wrap items-center gap-2">{children}</div>
    </div>
  );
}

/** An inline "are you sure" bar; used instead of window.confirm, which a plugin page may not get. */
export function ConfirmBar({
  message,
  confirmLabel,
  destructive,
  busy,
  onConfirm,
  onCancel,
}: {
  message: string;
  confirmLabel: string;
  destructive?: boolean;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <div role="alertdialog" aria-label={tr("確認", "Confirm")} className="mt-3 rounded border border-border bg-background p-2">
      <p className="whitespace-pre-wrap break-words text-sm">{message}</p>
      <div className="mt-2 flex justify-end gap-2">
        <Button size="sm" variant="ghost" disabled={busy} onClick={onCancel}>
          {tr("やめる", "Cancel")}
        </Button>
        <Button size="sm" variant={destructive ? "destructive" : "default"} disabled={busy} onClick={onConfirm}>
          {confirmLabel}
        </Button>
      </div>
    </div>
  );
}

export function PanelFrame({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  return (
    <div className="mt-3 rounded border border-border bg-background">
      <div className="flex items-center justify-between border-b border-border px-2 py-1">
        <span className="text-xs font-medium">{title}</span>
        <Button size="icon" variant="ghost" className="size-6" aria-label={tr("閉じる", "Close")} onClick={onClose}>
          <Icon name="CircleX" className="size-3.5" />
        </Button>
      </div>
      <div className="p-3">{children}</div>
    </div>
  );
}

export function TextViewer({ title, text, markdown, onClose }: { title: string; text: string; markdown: boolean; onClose: () => void }) {
  return (
    <PanelFrame title={title} onClose={onClose}>
      <div className="max-h-[28rem] overflow-auto">
        {markdown ? <Markdown content={text || tr("（空）", "(empty)")} /> : <pre className="whitespace-pre-wrap break-words text-[11px]">{text || tr("（空）", "(empty)")}</pre>}
      </div>
    </PanelFrame>
  );
}

/** The outcome of the last action: a line, a PR link when there is one, and any extra output. */
export function ResultNote({ result }: { result: TaskResult | null }) {
  if (!result) return null;
  return (
    <div className={cn("mt-3 rounded border p-2 text-sm", result.ok ? "border-border bg-background" : "border-destructive/40 bg-destructive/10")}>
      <div className="flex items-start gap-2">
        <Icon name={result.ok ? "CircleCheck" : "AlertCircle"} className={cn("mt-0.5 size-4 shrink-0", result.ok ? "text-primary" : "text-destructive")} />
        <div className="min-w-0 flex-1">
          <p className="whitespace-pre-wrap break-words">{result.message}</p>
          {result.url ? (
            <a href={result.url} target="_blank" rel="noreferrer" className="break-all text-xs text-primary hover:underline">
              {result.url}
            </a>
          ) : null}
        </div>
      </div>
      {result.output.trim() !== "" ? <pre className="mt-2 max-h-48 overflow-auto rounded bg-muted p-2 text-[11px]">{result.output.trim()}</pre> : null}
    </div>
  );
}

/** One file's patch with added / removed lines coloured. */
export function PatchView({ patch }: { patch: string }) {
  if (patch.trim() === "") return <p className="p-2 text-xs text-muted-foreground">{tr("（差分なし。バイナリファイルか、内容に変更がありません）", "(No diff. The file is binary or has no changes.)")}</p>;
  return (
    <pre className="max-h-96 overflow-auto bg-muted/40 p-2 text-[11px] leading-relaxed">
      {patch.split("\n").map((line, index) => (
        <span
          key={index}
          className={cn(
            "block whitespace-pre-wrap break-all",
            line.startsWith("+++") || line.startsWith("---") || line.startsWith("diff ") || line.startsWith("index ")
              ? "text-muted-foreground"
              : line.startsWith("+")
                ? "bg-primary/10 text-primary"
                : line.startsWith("-")
                  ? "bg-destructive/10 text-destructive"
                  : line.startsWith("@@")
                    ? "text-muted-foreground"
                    : "",
          )}
        >
          {line === "" ? " " : line}
        </span>
      ))}
    </pre>
  );
}

// ---------------------------------------------------------------------------
// bb thread providers

export const THREAD_PROVIDERS = [
  { value: "claude-code", label: "Claude Code" },
  { value: "codex", label: "Codex" },
  { value: "pi", label: "Pi" },
  { value: "acp-takt", label: "TAKT" },
];

const PROVIDER_KEY = "bb-plugin-takt.threadProvider";

/** The last chosen provider, remembered per browser. */
export function useThreadProvider(): [string, (value: string) => void] {
  const [provider, setProvider] = useState("claude-code");
  useEffect(() => {
    try {
      const saved = localStorage.getItem(PROVIDER_KEY);
      if (saved && THREAD_PROVIDERS.some((entry) => entry.value === saved)) setProvider(saved);
    } catch {
      // Storage can be unavailable; the default stays.
    }
  }, []);
  const update = (value: string) => {
    setProvider(value);
    try {
      localStorage.setItem(PROVIDER_KEY, value);
    } catch {
      // Not remembered; the choice still applies now.
    }
  };
  return [provider, update];
}

export function ProviderSelect({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return <Select value={value} onChange={onChange} label={tr("スレッドのエージェント", "Thread agent")} options={THREAD_PROVIDERS} />;
}

// ---------------------------------------------------------------------------
// takt_get_run text views

/** Read a forward-paged text view (task / instruction) of a run, 4 KiB at a time. */
export async function readRunText(rpc: Rpc, projectId: string, args: Json, key: "task" | "instruction", maxSlices = 32): Promise<string> {
  let text = "";
  let offset = 0;
  for (let slice = 0; slice < maxSlices; slice += 1) {
    const response = await callTakt<Json>(rpc, projectId, "takt_get_run", { ...args, offset, maxBytes: 4096 });
    const part = response[key] as Json | undefined;
    const chunk = str(part?.content);
    text += chunk;
    const next = part?.nextOffset;
    if (typeof next !== "number" || chunk === "") return text;
    offset = next;
  }
  return tr(`${text}\n…（以降は省略）`, `${text}\n… (rest omitted)`);
}
