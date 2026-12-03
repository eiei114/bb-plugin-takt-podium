// inbox (host side): goal proposals and their decisions through the director
// bridge; AI recommendations as a detached job (worker.ts) with a cache.
import { mkdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, extname, isAbsolute, join, resolve, sep } from "node:path";
import type { HostHandlersFor } from "../../lib/contract-kit.js";
import { findTaktRoot, jobStatus, nodeStep, startJob, type HostContext } from "../../lib/host-lib.js";
import { runDirectorBridge } from "../director/bridge.js";
import type { InboxMedia, InboxProposal, StoredRecommendation, inboxHostMethods } from "./contract.js";
import { INBOX_SOURCE } from "./worker.js";
import { lang, tr } from "../../lib/lang.js";

const KIND = "inbox";
const KEY = "recommendations";

function outFile(context: HostContext): string {
  const dir = join(context.experimental_paths.dataDir, KIND);
  mkdirSync(dir, { recursive: true });
  return join(dir, "recommendations.json");
}

function readRecommendations(context: HostContext): Record<string, StoredRecommendation> {
  try {
    return (JSON.parse(readFileSync(outFile(context), "utf8")) as { recommendations?: Record<string, StoredRecommendation> }).recommendations ?? {};
  } catch {
    return {};
  }
}

const MEDIA_TYPES: Record<string, { kind: InboxMedia["kind"]; mime: string; limit: number }> = {
  ".png": { kind: "image", mime: "image/png", limit: 8 << 20 },
  ".jpg": { kind: "image", mime: "image/jpeg", limit: 8 << 20 },
  ".jpeg": { kind: "image", mime: "image/jpeg", limit: 8 << 20 },
  ".gif": { kind: "image", mime: "image/gif", limit: 8 << 20 },
  ".webp": { kind: "image", mime: "image/webp", limit: 8 << 20 },
  ".svg": { kind: "image", mime: "image/svg+xml", limit: 2 << 20 },
  ".mp4": { kind: "video", mime: "video/mp4", limit: 20 << 20 },
  ".webm": { kind: "video", mime: "video/webm", limit: 20 << 20 },
  ".mov": { kind: "video", mime: "video/quicktime", limit: 20 << 20 },
  ".html": { kind: "html", mime: "text/html", limit: 2 << 20 },
  ".htm": { kind: "html", mime: "text/html", limit: 2 << 20 },
};

/**
 * Read media an inbox item refers to. Only files inside the repository, or in
 * TAKT's clones next to it (worktree_dir default ../takt-worktrees), are read.
 */
function readMedia(cwd: string, reference: string): InboxMedia {
  const base: InboxMedia = { path: reference, kind: "other", mime: null, dataUrl: null, html: null, size: null, error: null };
  const type = MEDIA_TYPES[extname(reference).toLowerCase()];
  if (!type) return { ...base, error: tr("対応していない形式です", "Unsupported format") };
  let repository: string;
  try {
    repository = realpathSync(cwd);
  } catch {
    return { ...base, kind: type.kind, error: tr("リポジトリが見つかりません", "Repository not found") };
  }
  const candidate = isAbsolute(reference) ? reference : resolve(repository, reference.replace(/^\.\//, ""));
  let real: string;
  try {
    real = realpathSync(candidate);
  } catch {
    return { ...base, kind: type.kind, mime: type.mime, error: tr("ファイルが見つかりません", "File not found") };
  }
  const allowed = [repository + sep, join(dirname(repository), "takt-worktrees") + sep];
  if (!allowed.some((root) => real.startsWith(root))) return { ...base, kind: type.kind, mime: type.mime, error: tr("リポジトリの外のファイルは表示しません", "Files outside the repository are not shown") };
  const size = statSync(real).size;
  if (size > type.limit) return { ...base, kind: type.kind, mime: type.mime, size, error: tr(`大きすぎるため表示しません（${Math.round(size / 1048576)} MB）`, `Too large to show (${Math.round(size / 1048576)} MB)`) };
  const data = readFileSync(real);
  if (type.kind === "html") return { ...base, kind: "html", mime: type.mime, size, html: data.toString("utf8") };
  return { ...base, kind: type.kind, mime: type.mime, size, dataUrl: `data:${type.mime};base64,${data.toString("base64")}` };
}

export function inboxHostHandlers(): HostHandlersFor<typeof inboxHostMethods> {
  return {
    inbox_proposals: async (_input, context) => runDirectorBridge<{ proposals: InboxProposal[] }>(context, "proposals", {}, context.signal),
    inbox_decide_proposal: ({ assignment, revision, approve }, context) =>
      runDirectorBridge<{ ok: boolean; message: string }>(context, "decide_proposal", { assignment, revision, approve }, context.signal),
    inbox_media: ({ cwd, paths }) => ({ media: paths.map((reference) => readMedia(cwd, reference)) }),
    inbox_recommendations: (_input, context) => ({ recommendations: readRecommendations(context), running: jobStatus(context, KIND, KEY, 1).running }),
    inbox_recommend: ({ cwd, questions }, context) => {
      if (jobStatus(context, KIND, KEY, 1).running) return { started: false };
      const root = findTaktRoot();
      if (!root) throw new Error(tr("takt が見つかりません（PATH を確認してください）", "takt not found (check your PATH)"));
      startJob(context, {
        kind: KIND,
        key: KEY,
        mode: "recommend",
        cwd,
        script: 'exec node --input-type=module -e "$1"',
        args: [INBOX_SOURCE],
        windows: () => ({ steps: [nodeStep(INBOX_SOURCE)] }),
        env: { BB_TAKT_ROOT: root, BB_TAKT_INPUT: JSON.stringify({ uiLang: lang(), questions, out: outFile(context) }) },
      });
      return { started: true };
    },
  };
}
