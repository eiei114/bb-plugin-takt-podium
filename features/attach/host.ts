// 添付 (host side): write an uploaded file, chunk by chunk, into
// <checkout or task clone>/.takt/bb-attachments/<date>/<uploadId>-<name>.
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, extname, isAbsolute, join, resolve, sep } from "node:path";
import type { HostHandlersFor } from "../../lib/contract-kit.js";
import { childEnv } from "../../lib/host-lib.js";
import { ATTACH_EXTENSIONS, ATTACH_MAX_BYTES, type attachHostMethods } from "./contract.js";
import { tr } from "../../lib/lang.js";

export const ATTACH_DIR = "bb-attachments";

function inside(path: string, base: string): boolean {
  return path.startsWith(base.endsWith(sep) ? base : base + sep);
}

function real(path: string): string | null {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
}

/** The checkout, or a TAKT clone of it (in a place TAKT puts clones). */
function baseDir(cwd: string, worktreePath: string | undefined): string {
  const root = real(cwd);
  if (!root) throw new Error(tr(`チェックアウトがありません: ${cwd}`, `No checkout: ${cwd}`));
  if (!worktreePath) return root;
  const target = real(worktreePath);
  if (!target || !statSync(target).isDirectory()) throw new Error(tr(`作業ツリーがありません: ${worktreePath}`, `Worktree not found: ${worktreePath}`));
  if (target === root) return root;
  const configDir = process.env.TAKT_CONFIG_DIR || join(homedir(), ".takt");
  const bases = [join(dirname(root), "takt-worktrees"), join(root, ".takt", "worktrees"), join(configDir, "worktrees")].map((path) => real(path) ?? resolve(path));
  if (!bases.some((base) => inside(target, base)) || !existsSync(join(target, ".git"))) throw new Error(tr(`TAKT の作業ツリーではありません: ${worktreePath}`, `Not a TAKT worktree: ${worktreePath}`));
  return target;
}

function safeName(name: string): string {
  const plain = basename(name).normalize("NFC").replace(/[^\p{L}\p{N}._-]+/gu, "_").replace(/^[._]+/, "");
  const extension = extname(plain).slice(1).toLowerCase();
  if (!(ATTACH_EXTENSIONS as readonly string[]).includes(extension)) throw new Error(tr(`添付できない種類のファイルです: ${name}（画像・動画・PDF のみ）`, `Cannot attach this type of file: ${name} (images, videos and PDFs only)`));
  const stem = plain.slice(0, plain.length - extension.length - 1).slice(0, 80) || "file";
  return `${stem}.${extension}`;
}

/** Keep .takt/bb-attachments out of git (as TAKT keeps .takt/runs out in its clones). */
function keepOutOfGit(base: string): void {
  const git = (args: string[]) => execFileSync("git", ["-C", base, ...args], { env: childEnv(), stdio: ["ignore", "pipe", "ignore"], timeout: 10_000 }).toString().trim();
  try {
    git(["check-ignore", "-q", `.takt/${ATTACH_DIR}/probe.png`]);
    return;
  } catch {
    // Not ignored (or not a repository): add it to info/exclude below.
  }
  try {
    const relative = git(["rev-parse", "--git-path", "info/exclude"]);
    const exclude = isAbsolute(relative) ? relative : join(base, relative);
    const line = `/.takt/${ATTACH_DIR}/`;
    const current = existsSync(exclude) ? readFileSync(exclude, "utf8") : "";
    if (current.split("\n").includes(line)) return;
    mkdirSync(dirname(exclude), { recursive: true });
    appendFileSync(exclude, `${current === "" || current.endsWith("\n") ? "" : "\n"}${line}\n`);
  } catch {
    // Not a git repository: nothing to keep out.
  }
}

export function attachHostHandlers(): HostHandlersFor<typeof attachHostMethods> {
  return {
    attachment_write: ({ cwd, worktreePath, uploadId, name, offset, data }) => {
      const base = baseDir(cwd, worktreePath);
      const chunk = Buffer.from(data, "base64");
      if (offset + chunk.length > ATTACH_MAX_BYTES) throw new Error(tr("ファイルが大きすぎます（1 GB まで）", "File is too large (1 GB max)"));
      // One folder per day (the id starts with the date), so old ones are easy to clear.
      const file = join(base, ".takt", ATTACH_DIR, uploadId.slice(0, 8), `${uploadId.slice(8)}-${safeName(name)}`);
      if (offset === 0) {
        mkdirSync(dirname(file), { recursive: true });
        keepOutOfGit(base);
        writeFileSync(file, chunk);
        return { path: file, bytes: chunk.length };
      }
      if (!existsSync(file)) throw new Error(tr("アップロードの続きが見つかりません。もう一度添付してください", "The upload to resume was not found. Attach the file again"));
      const size = statSync(file).size;
      // The same chunk sent again (a retried call): already written.
      if (size === offset + chunk.length) return { path: file, bytes: size };
      if (size !== offset) throw new Error(tr("アップロードの順番が崩れました。もう一度添付してください", "The upload chunks arrived out of order. Attach the file again"));
      appendFileSync(file, chunk);
      return { path: file, bytes: offset + chunk.length };
    },
  };
}
