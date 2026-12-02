// Small UI pieces shared by the Manager tab's sections.
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import { tr } from "../../lib/i18n";

export function SubTabs<T extends string>({ value, onChange, items }: { value: T; onChange: (value: T) => void; items: Array<{ id: T; label: string; badge?: number }> }) {
  return (
    <div role="tablist" className="flex flex-wrap gap-1 rounded-lg border border-border bg-muted/40 p-1">
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          role="tab"
          aria-selected={value === item.id}
          onClick={() => onChange(item.id)}
          className={cn(
            "inline-flex h-7 items-center gap-1 whitespace-nowrap rounded-md px-3 text-xs font-medium max-md:pointer-coarse:h-8",
            value === item.id ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
          )}
        >
          {item.label}
          {item.badge ? <span className="rounded bg-destructive/15 px-1 text-[10px] text-destructive">{item.badge}</span> : null}
        </button>
      ))}
    </div>
  );
}

/** A button that asks "really?" inline before running the action. */
export function ConfirmButton({
  label,
  icon,
  prompt,
  confirmLabel = tr("実行する", "Run"),
  variant = "outline",
  disabled,
  onConfirm,
}: {
  label: string;
  icon?: string;
  prompt: ReactNode;
  confirmLabel?: string;
  variant?: "outline" | "destructive" | "default";
  disabled?: boolean;
  onConfirm: () => void;
}) {
  const [asking, setAsking] = useState(false);
  if (!asking) {
    return (
      <Button size="sm" variant={variant} disabled={disabled} onClick={() => setAsking(true)}>
        {icon ? <Icon name={icon} className="size-3.5" /> : null}
        {label}
      </Button>
    );
  }
  return (
    <div role="alertdialog" className="w-full rounded-md border border-border bg-background p-2 text-xs">
      <div className="mb-2 whitespace-pre-wrap break-words">{prompt}</div>
      <div className="flex gap-2">
        <Button
          size="sm"
          variant={variant === "outline" ? "default" : variant}
          disabled={disabled}
          onClick={() => {
            setAsking(false);
            onConfirm();
          }}
        >
          {confirmLabel}
        </Button>
        <Button size="sm" variant="outline" onClick={() => setAsking(false)}>
          {tr("やめる", "Cancel")}
        </Button>
      </div>
    </div>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="block text-xs">
      <span className="mb-1 block font-medium text-muted-foreground">{label}</span>
      {children}
      {hint ? <span className="mt-1 block text-[11px] text-muted-foreground">{hint}</span> : null}
    </label>
  );
}

export function Pre({ children, className }: { children: ReactNode; className?: string }) {
  return <pre className={cn("max-h-72 overflow-auto whitespace-pre-wrap break-words rounded bg-muted p-2 text-[11px]", className)}>{children}</pre>;
}

export function Chip({ children, tone = "muted" }: { children: ReactNode; tone?: "muted" | "ok" | "warn" | "bad" }) {
  const toneClass = { muted: "bg-muted text-muted-foreground", ok: "bg-primary/15 text-primary", warn: "bg-amber-500/15 text-amber-600 dark:text-amber-400", bad: "bg-destructive/15 text-destructive" }[tone];
  return <span className={cn("inline-flex max-w-full shrink-0 items-center rounded px-1.5 py-0.5 text-[11px] font-medium", toneClass)}>{children}</span>;
}

/** Live log of a job: scrolls to the end when new lines arrive. */
export function JobLog({ lines, empty = tr("出力はまだありません。", "No output yet.") }: { lines: string[]; empty?: string }) {
  const ref = useRef<HTMLPreElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.scrollTop = ref.current.scrollHeight;
  }, [lines]);
  return (
    <pre ref={ref} aria-live="polite" className="max-h-72 min-h-16 overflow-auto whitespace-pre-wrap break-words rounded bg-muted p-2 text-[11px]">
      {lines.length > 0 ? lines.join("\n") : empty}
    </pre>
  );
}

export function splitLines(text: string): string[] {
  return text.split("\n").map((line) => line.trim()).filter((line) => line !== "");
}

export function shortSha(sha: unknown): string {
  return typeof sha === "string" ? sha.slice(0, 7) : "";
}

/** Pretty-print a tool result for the "result" box. */
export function resultText(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value, null, 2);
}
