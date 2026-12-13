// Media in inbox items: screenshots, recordings, HTML previews and links that a
// question or reply refers to — so design reviews ("どちらの UI が良いか",
// "この動作で問題ないか") can be judged from the card itself.
//
// TAKT's questions are text, so media appear as paths or URLs in the body or
// the options. Local files are read through the host (inside the repository
// or TAKT's clones next to it only); http(s) images and videos load directly;
// other URLs become links. A click enlarges any of them.
import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import type { Rpc } from "../../lib/ui";
import { usePortalScopeProps } from "../../lib/portal-scope";
import { tr } from "../../lib/i18n";
import type { InboxItem, InboxMedia } from "./contract";

const EXT = "png|jpe?g|gif|webp|svg|mp4|webm|mov|html?";
const MARKDOWN_IMAGE = /!\[[^\]]*\]\(([^)\s]+)\)/g;
const URL_PATTERN = /https?:\/\/[^\s)<>"'`」）]+/g;
const PATH_PATTERN = new RegExp(`(?<![\\w:/.-])((?:~?/|\\.{1,2}/)?[\\w@.\\-]+(?:/[\\w@.\\-]+)*\\.(?:${EXT}))(?![\\w-])`, "gi");

type Kind = InboxMedia["kind"];

function kindOf(reference: string): Kind {
  const ext = reference.split(/[?#]/)[0]!.split(".").at(-1)?.toLowerCase() ?? "";
  if (/^(png|jpe?g|gif|webp|svg)$/.test(ext)) return "image";
  if (/^(mp4|webm|mov)$/.test(ext)) return "video";
  if (/^html?$/.test(ext)) return "html";
  return "other";
}

export interface MediaRef {
  ref: string;
  remote: boolean;
  kind: Kind;
}

/** Media paths and URLs in a text, in order, without duplicates. */
export function mediaRefs(text: string): MediaRef[] {
  const found: MediaRef[] = [];
  const add = (ref: string, remote: boolean) => {
    const clean = ref.replace(/[.,;:]+$/, "");
    if (!found.some((entry) => entry.ref === clean)) found.push({ ref: clean, remote, kind: kindOf(clean) });
  };
  for (const match of text.matchAll(MARKDOWN_IMAGE)) add(match[1]!, /^https?:/.test(match[1]!));
  for (const match of text.matchAll(URL_PATTERN)) add(match[0], true);
  const withoutUrls = text.replace(URL_PATTERN, " ");
  for (const match of withoutUrls.matchAll(PATH_PATTERN)) add(match[1]!, false);
  return found;
}

/** For each option, the media it shows: in the option text, or on a body line naming it (「A案: shot-a.png」). */
export function optionMedia(item: InboxItem): Map<string, MediaRef> {
  const result = new Map<string, MediaRef>();
  const lines = item.body.split("\n");
  for (const option of item.options) {
    const own = mediaRefs(option).find((entry) => entry.kind !== "other");
    if (own) {
      result.set(option, own);
      continue;
    }
    const label = option.trim();
    const line = lines.find((text) => label.length > 0 && text.includes(label) && mediaRefs(text).some((entry) => entry.kind !== "other"));
    const found = line ? mediaRefs(line).find((entry) => entry.kind !== "other") : undefined;
    if (found) result.set(option, found);
  }
  return result;
}

/** Load the local media of an item through the host. */
export function useItemMedia(rpc: Rpc, item: InboxItem): { refs: MediaRef[]; media: Map<string, InboxMedia> } {
  const refs = useMemo(() => mediaRefs(`${item.body}\n${item.options.join("\n")}`), [item.body, item.options]);
  const [media, setMedia] = useState<Map<string, InboxMedia>>(new Map());
  const local = refs.filter((entry) => !entry.remote && entry.kind !== "other").map((entry) => entry.ref);
  const key = local.join("\n");
  useEffect(() => {
    setMedia(new Map());
    if (local.length === 0 || !item.projectId || !item.repositoryDirectory) return;
    let cancelled = false;
    rpc.call("inbox_media", { projectId: item.projectId, repositoryDirectory: item.repositoryDirectory, paths: local.slice(0, 12) }).then(
      (result) => {
        if (!cancelled) setMedia(new Map(result.media.map((entry) => [entry.path, entry])));
      },
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rpc, item.id, key]);
  return { refs, media };
}

type Shown = { kind: Kind; src: string | null; html: string | null; label: string; failed?: boolean };

function shownOf(entry: MediaRef, media: Map<string, InboxMedia>): Shown | null {
  if (entry.remote) return entry.kind === "other" ? null : { kind: entry.kind, src: entry.ref, html: null, label: entry.ref };
  const loaded = media.get(entry.ref);
  if (!loaded) return { kind: entry.kind, src: null, html: null, label: entry.ref };
  return { kind: loaded.kind, src: loaded.dataUrl, html: loaded.html, label: loaded.error ? tr(`${entry.ref}（${loaded.error}）`, `${entry.ref} (${loaded.error})`) : entry.ref, failed: Boolean(loaded.error) };
}

function Preview({ shown, large = false }: { shown: Shown; large?: boolean }) {
  // The enlarged view is capped by the *visible* viewport height (dvh), not the
  // layout viewport (vh): on a phone vh still counts the area the browser's own
  // bars cover, so 85vh plus the footer row below it did not fit and pushed the
  // footer (open in new tab / close) off the screen. dvh equals vh on a desktop,
  // where nothing changes.
  const box = large ? "max-h-[85dvh] max-w-[90vw]" : "max-h-56 w-full";
  if (shown.kind === "image") {
    return shown.src ? <img src={shown.src} alt={shown.label} className={cn("rounded bg-muted object-contain", box)} /> : <Placeholder label={shown.label} failed={shown.failed} />;
  }
  if (shown.kind === "video") {
    return shown.src ? <video src={shown.src} controls autoPlay={large} className={cn("rounded bg-black", box)} /> : <Placeholder label={shown.label} failed={shown.failed} />;
  }
  if (shown.kind === "html") {
    if (shown.html !== null) return <iframe title={shown.label} srcDoc={shown.html} sandbox="allow-scripts" className={cn("rounded border border-border bg-white", large ? "h-[85dvh] w-[90vw]" : "h-56 w-full")} />;
    if (shown.src) return <iframe title={shown.label} src={shown.src} sandbox="allow-scripts allow-same-origin" className={cn("rounded border border-border bg-white", large ? "h-[85dvh] w-[90vw]" : "h-56 w-full")} />;
    return <Placeholder label={shown.label} failed={shown.failed} />;
  }
  return <Placeholder label={shown.label} failed={shown.failed} />;
}

function Placeholder({ label, failed = false }: { label: string; failed?: boolean }) {
  return (
    <div className="flex h-24 w-full items-center justify-center rounded border border-dashed border-border px-2 text-center text-[11px] text-muted-foreground">
      {failed ? label : tr(`${label} を読み込み中…`, `Loading ${label}…`)}
    </div>
  );
}

/** Lightboxes open now: while one is, the inbox's card shortcuts stay off (the card behind is not decided). */
let openLightboxes = 0;
export function lightboxOpen(): boolean {
  return openLightboxes > 0;
}

/**
 * Full-screen view; Esc or a click outside closes it (before the inbox sees the
 * key). Portaled to the page body: inside the card it would move with a swiped
 * card and could not be pinch-zoomed on a phone.
 */
export function Lightbox({ shown, onClose }: { shown: Shown; onClose: () => void }) {
  const scope = usePortalScopeProps();
  useEffect(() => {
    openLightboxes += 1;
    return () => {
      openLightboxes -= 1;
    };
  }, []);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopImmediatePropagation();
      event.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);
  return createPortal(
    <div
      {...scope}
      role="dialog"
      aria-label={shown.label}
      data-no-sidebar-swipe=""
      data-no-secondary-panel-swipe=""
      className="fixed inset-0 z-50 flex flex-col items-center justify-center gap-2 bg-black/85 p-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-[max(1rem,env(safe-area-inset-top))]"
      onClick={onClose}
    >
      {/* The enlarged media shrinks to the space left after the footer row and
          scrolls inside this box when it is still too tall, so the footer never
          leaves the screen. */}
      <div className="min-h-0 w-full max-w-full overflow-y-auto text-center" onClick={(event) => event.stopPropagation()}>
        <Preview shown={shown} large />
      </div>
      <div className="flex max-w-full shrink-0 flex-wrap items-center justify-center gap-x-3 gap-y-1 text-xs text-white/80" onClick={(event) => event.stopPropagation()}>
        <span className="min-w-0 max-w-[70vw] truncate">{shown.label}</span>
        {shown.src && shown.src.startsWith("http") ? (
          <a href={shown.src} target="_blank" rel="noreferrer" className="underline">
            {tr("新しいタブで開く", "Open in new tab")}
          </a>
        ) : null}
        <Button size="sm" variant="outline" onClick={onClose}>
          {tr("閉じる", "Close")}
          <span className="pointer-coarse:hidden">{tr("（Esc）", " (Esc)")}</span>
        </Button>
      </div>
    </div>,
    document.body,
  );
}

/** The item's media as a gallery (and its other links as chips). */
export function MediaGallery({ refs, media, skip = [] }: { refs: MediaRef[]; media: Map<string, InboxMedia>; skip?: string[] }) {
  const [open, setOpen] = useState<Shown | null>(null);
  const visual = refs.filter((entry) => entry.kind !== "other" && !skip.includes(entry.ref));
  const links = refs.filter((entry) => entry.kind === "other" && entry.remote);
  if (visual.length === 0 && links.length === 0) return null;
  return (
    <div className="mt-3 space-y-2">
      {visual.length > 0 ? (
        <div className={cn("grid grid-cols-1 gap-2", visual.length > 1 ? "sm:grid-cols-2" : "")}>
          {visual.map((entry) => {
            const shown = shownOf(entry, media)!;
            return (
              <figure key={entry.ref} className="group relative">
                <button type="button" className="block w-full" onClick={() => setOpen(shown)} aria-label={tr(`${shown.label} を拡大`, `Enlarge ${shown.label}`)}>
                  {shown.kind === "html" ? (
                    <div className="pointer-events-none">
                      <Preview shown={shown} />
                    </div>
                  ) : (
                    <Preview shown={shown} />
                  )}
                </button>
                <figcaption className="mt-1 flex items-center gap-1 text-[11px] text-muted-foreground">
                  <Icon name={shown.kind === "video" ? "Play" : shown.kind === "html" ? "ExternalLink" : "Eye"} className="size-3 shrink-0" />
                  <span className="min-w-0 truncate">{entry.ref}</span>
                </figcaption>
              </figure>
            );
          })}
        </div>
      ) : null}
      {links.length > 0 ? (
        <div className="flex flex-wrap gap-1.5">
          {links.map((entry) => (
            <a key={entry.ref} href={entry.ref} target="_blank" rel="noreferrer" className="inline-flex max-w-full items-center gap-1 rounded-full border border-border px-2 py-0.5 text-xs text-primary hover:bg-muted">
              <Icon name="ExternalLink" className="size-3 shrink-0" />
              <span className="truncate">{entry.ref.replace(/^https?:\/\//, "")}</span>
            </a>
          ))}
        </div>
      ) : null}
      {open ? <Lightbox shown={open} onClose={() => setOpen(null)} /> : null}
    </div>
  );
}

/** Options that show media, as comparison cards (A案 / B案…), still chosen with 1–9. */
export function OptionCards({
  item,
  media,
  byOption,
  armedValue,
  onChoose,
}: {
  item: InboxItem;
  media: Map<string, InboxMedia>;
  byOption: Map<string, MediaRef>;
  armedValue: string | null;
  onChoose: (option: string) => void;
}) {
  const [open, setOpen] = useState<Shown | null>(null);
  return (
    <div className={cn("mt-3 grid grid-cols-1 gap-2", item.options.length > 1 ? "sm:grid-cols-2" : "")}>
      {item.options.map((option, index) => {
        const entry = byOption.get(option);
        const shown = entry ? shownOf(entry, media) : null;
        const recommended = item.recommendation?.value === option;
        return (
          <div key={option} className={cn("rounded-lg border p-2", recommended ? "border-primary" : "border-border", armedValue === option && "ring-2 ring-amber-500")}>
            {shown ? (
              <button type="button" className="block w-full" onClick={() => setOpen(shown)} aria-label={tr(`${option} を拡大`, `Enlarge ${option}`)}>
                {shown.kind === "html" ? (
                  <div className="pointer-events-none">
                    <Preview shown={shown} />
                  </div>
                ) : (
                  <Preview shown={shown} />
                )}
              </button>
            ) : null}
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <span className="shrink-0 rounded bg-muted px-1.5 text-[11px]">{index + 1}</span>
              <span className="min-w-[min(100%,8rem)] flex-1 break-words text-sm">{option}</span>
              {recommended ? <span className="shrink-0 text-[11px] text-primary">{tr("おすすめ", "Recommended")}</span> : null}
              <Button size="sm" variant={recommended ? "default" : "outline"} className="ml-auto" onClick={() => onChoose(option)}>
                {armedValue === option ? tr("もう一度押して確定", "Press again to confirm") : tr("これにする", "Choose this")}
              </Button>
            </div>
          </div>
        );
      })}
      {open ? <Lightbox shown={open} onClose={() => setOpen(null)} /> : null}
    </div>
  );
}
