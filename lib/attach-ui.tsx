// 添付 (page side): pick, paste or drop images and videos next to an
// instruction. Each file uploads at once (in chunks) to where the task's agent
// works; sending adds their paths to the instruction (withAttachments).
import { useCallback, useEffect, useRef, useState, type ClipboardEvent, type DragEvent } from "react";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import { ATTACH_CHUNK, ATTACH_EXTENSIONS, ATTACH_MAX_BYTES } from "../features/attach/contract";
import { errorText, type Rpc } from "./ui";
import { tr } from "./i18n";

export interface Attached {
  key: string;
  name: string;
  kind: "image" | "video" | "other";
  size: number;
  /** Object URL for the thumbnail (images and videos). */
  preview: string | null;
  /** Saved path on the task's machine, once uploaded. */
  path: string | null;
  sent: number;
  error: string | null;
}

function kindOf(file: File): Attached["kind"] {
  if (file.type.startsWith("image/")) return "image";
  if (file.type.startsWith("video/")) return "video";
  return "other";
}

const MIME_EXT: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp", "image/heic": "heic", "video/mp4": "mp4", "video/quicktime": "mov", "video/webm": "webm" };

/** A name with an extension the host accepts (pasted screenshots come as "image.png" or with no name). */
function nameOf(file: File): string | null {
  const extension = file.name.includes(".") ? file.name.split(".").at(-1)!.toLowerCase() : "";
  if ((ATTACH_EXTENSIONS as readonly string[]).includes(extension)) return file.name;
  const fromType = MIME_EXT[file.type];
  return fromType ? `${file.name.replace(/\.[^.]*$/, "") || "pasted"}.${fromType}` : null;
}

function localDate(): string {
  const now = new Date();
  return `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, "0")}${String(now.getDate()).padStart(2, "0")}`;
}

function randomId(): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function toBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  return btoa(binary);
}

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

/** The instruction with the attached files' paths after it (as TAKT's steps read task images: by path). */
export function withAttachments(text: string, attached: Attached[]): string {
  const ready = attached.filter((entry) => entry.path !== null);
  if (ready.length === 0) return text.trim();
  const label = (entry: Attached) => (entry.kind === "image" ? tr("画像", "Image") : entry.kind === "video" ? tr("動画", "Video") : tr("ファイル", "File"));
  const lines = [
    tr("添付ファイル（パスのファイルを開いて確認してください）:", "Attached files (open the files at these paths to check them):"),
    ...ready.map((entry) => `- ${label(entry)}: ${entry.path}`),
  ];
  if (ready.some((entry) => entry.kind === "video")) lines.push(tr("動画をそのまま見られないときは、ffmpeg などで要所の静止画を取り出して確認してください。", "If you cannot view a video as is, extract still frames of the key moments with ffmpeg or similar and check those."));
  return [text.trim(), lines.join("\n")].filter(Boolean).join("\n\n");
}

export interface AttachmentState {
  items: Attached[];
  /** Some file is still uploading. */
  uploading: boolean;
  /** Uploaded files (what withAttachments adds). */
  ready: Attached[];
  add: (files: File[]) => void;
  remove: (key: string) => void;
  clear: () => void;
  /** Spread on the area that takes pasted or dropped files. */
  zone: { onPaste: (event: ClipboardEvent) => void; onDragOver: (event: DragEvent) => void; onDrop: (event: DragEvent) => void };
  error: string | null;
}

/** Files attached to one instruction, saved into `worktreePath` (the task's clone) or the checkout. */
export function useAttachments(rpc: Rpc, projectId: string | null, worktreePath?: string | null): AttachmentState {
  const [items, setItems] = useState<Attached[]>([]);
  const [error, setError] = useState<string | null>(null);
  const cancelled = useRef(new Set<string>());
  const previews = useRef(new Set<string>());
  useEffect(
    () => () => {
      for (const url of previews.current) URL.revokeObjectURL(url);
    },
    [],
  );

  const patch = useCallback((key: string, change: Partial<Attached>) => setItems((current) => current.map((entry) => (entry.key === key ? { ...entry, ...change } : entry))), []);

  const upload = useCallback(
    async (key: string, file: File, name: string) => {
      if (!projectId) return;
      const uploadId = `${localDate()}${randomId()}`;
      try {
        let offset = 0;
        let path: string | null = null;
        do {
          if (cancelled.current.has(key)) return;
          const chunk = file.slice(offset, offset + ATTACH_CHUNK);
          const data = toBase64(await chunk.arrayBuffer());
          const result = await rpc.call("attachment_write", { projectId, ...(worktreePath ? { worktreePath } : {}), uploadId, name, offset, data });
          offset = result.bytes;
          path = result.path;
          patch(key, { sent: offset });
        } while (offset < file.size);
        patch(key, { path });
      } catch (cause) {
        patch(key, { error: errorText(cause) });
      }
    },
    [rpc, projectId, worktreePath, patch],
  );

  const add = useCallback(
    (files: File[]) => {
      setError(null);
      const refused: string[] = [];
      const added: Attached[] = [];
      for (const file of files) {
        const name = nameOf(file);
        if (!name) {
          refused.push(`${file.name || tr("（名前なし）", "(no name)")}: ${tr("画像・動画・PDF のみ添付できます", "Only images, videos and PDFs can be attached")}`);
          continue;
        }
        if (file.size > ATTACH_MAX_BYTES) {
          refused.push(`${file.name}: ${tr("1 GB を超えています", "Larger than 1 GB")}`);
          continue;
        }
        const kind = kindOf(file);
        const preview = kind === "image" || kind === "video" ? URL.createObjectURL(file) : null;
        if (preview) previews.current.add(preview);
        const entry: Attached = { key: randomId(), name, kind, size: file.size, preview, path: null, sent: 0, error: null };
        added.push(entry);
        void upload(entry.key, file, name);
      }
      if (added.length > 0) setItems((current) => [...current, ...added]);
      if (refused.length > 0) setError(refused.join("\n"));
    },
    [upload],
  );

  const remove = useCallback((key: string) => {
    cancelled.current.add(key);
    setItems((current) => {
      const entry = current.find((candidate) => candidate.key === key);
      if (entry?.preview) {
        URL.revokeObjectURL(entry.preview);
        previews.current.delete(entry.preview);
      }
      return current.filter((candidate) => candidate.key !== key);
    });
  }, []);

  const clear = useCallback(() => {
    setItems((current) => {
      for (const entry of current) {
        cancelled.current.add(entry.key);
        if (entry.preview) {
          URL.revokeObjectURL(entry.preview);
          previews.current.delete(entry.preview);
        }
      }
      return [];
    });
    setError(null);
  }, []);

  const zone = {
    onPaste: (event: ClipboardEvent) => {
      const files = Array.from(event.clipboardData.files);
      if (files.length === 0) return;
      event.preventDefault();
      add(files);
    },
    onDragOver: (event: DragEvent) => {
      if ([...event.dataTransfer.types].includes("Files")) event.preventDefault();
    },
    onDrop: (event: DragEvent) => {
      const files = Array.from(event.dataTransfer.files);
      if (files.length === 0) return;
      event.preventDefault();
      add(files);
    },
  };

  return {
    items,
    uploading: items.some((entry) => entry.path === null && entry.error === null),
    ready: items.filter((entry) => entry.path !== null),
    add,
    remove,
    clear,
    zone,
    error,
  };
}

/** The 添付 button (a file picker; pasting or dropping onto the zone works too). */
export function AttachButton({ state, label = true, disabled = false }: { state: AttachmentState; label?: boolean; disabled?: boolean }) {
  const input = useRef<HTMLInputElement | null>(null);
  return (
    <>
      <input
        ref={input}
        type="file"
        multiple
        accept="image/*,video/*,application/pdf"
        className="hidden"
        onChange={(event) => {
          state.add(Array.from(event.target.files ?? []));
          event.target.value = "";
        }}
      />
      <Button type="button" size="sm" variant="ghost" disabled={disabled} onClick={() => input.current?.click()} aria-label={tr("画像・動画を添付（貼り付け・ドロップでも）", "Attach images or videos (you can also paste or drop them)")}>
        <Icon name="Plus" className="size-3.5" />
        {label ? tr("画像・動画", "Images and videos") : null}
      </Button>
    </>
  );
}

/** The attached files: thumbnails, upload progress, remove; and why a file was refused. */
export function AttachmentList({ state }: { state: AttachmentState }) {
  const failed = state.items.find((entry) => entry.error);
  if (state.items.length === 0 && !state.error) return null;
  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
      {state.items.map((entry) => (
        <span key={entry.key} className={cn("flex max-w-[16rem] items-center gap-1.5 rounded-md border border-border bg-muted/40 py-0.5 pl-0.5 pr-1 text-[11px]", entry.error && "border-destructive/60")} title={entry.error ?? entry.path ?? entry.name}>
          {entry.preview && entry.kind === "image" ? (
            <img src={entry.preview} alt="" className="size-7 rounded object-cover" />
          ) : entry.preview && entry.kind === "video" ? (
            <video src={entry.preview} muted className="size-7 rounded object-cover" />
          ) : (
            <Icon name="FileText" className="size-4 text-muted-foreground" />
          )}
          <span className="min-w-0 truncate">{entry.name}</span>
          <span className="shrink-0 text-muted-foreground">
            {entry.error ? tr("失敗", "Failed") : entry.path ? formatSize(entry.size) : `${Math.floor((entry.sent / Math.max(entry.size, 1)) * 100)}%`}
          </span>
          <button type="button" className="shrink-0 rounded text-muted-foreground hover:text-foreground" onClick={() => state.remove(entry.key)} aria-label={tr(`${entry.name} を外す`, `Remove ${entry.name}`)}>
            <Icon name="CircleX" className="size-3.5" />
          </button>
        </span>
      ))}
      {state.error ? <span className="w-full whitespace-pre-line text-[11px] text-destructive">{state.error}</span> : null}
      {failed ? <span className="w-full text-[11px] text-destructive">{failed.name}: {failed.error}</span> : null}
    </div>
  );
}

/** Button and list together, under a text area. */
export function AttachmentBar({ state, disabled = false }: { state: AttachmentState; disabled?: boolean }) {
  return (
    <div className="mt-1">
      <AttachButton state={state} disabled={disabled} />
      <AttachmentList state={state} />
    </div>
  );
}
