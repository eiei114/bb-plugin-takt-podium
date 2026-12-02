// 添付: images and videos sent with an instruction (追加指示, /tell, a requeue
// note, an inbox answer). TAKT's instructions are text, and its workflow steps
// read task images by path too, so a file is saved where the agent works (the
// task's clone, else the checkout) under .takt/bb-attachments/ (kept out of
// git), and the instruction names its path.
import { z } from "zod";

/** Bytes per upload call (before base64). */
export const ATTACH_CHUNK = 1_536 * 1024;
/** Largest file accepted. */
export const ATTACH_MAX_BYTES = 1024 * 1024 * 1024;
export const ATTACH_EXTENSIONS = ["png", "jpg", "jpeg", "gif", "webp", "heic", "heif", "bmp", "tif", "tiff", "svg", "mp4", "mov", "m4v", "webm", "avi", "mkv", "pdf"] as const;

const chunkFields = {
  /** The task's clone (or the checkout itself) to save into; the checkout when absent. */
  worktreePath: z.string().min(1).optional(),
  /** Id of this upload: its local date (YYYYMMDD, the folder it goes in), then random lowercase letters and digits. */
  uploadId: z.string().regex(/^\d{8}[a-z0-9]{8,32}$/),
  name: z.string().min(1).max(300),
  /** Where this chunk starts; 0 starts the file. */
  offset: z.number().int().min(0).max(ATTACH_MAX_BYTES),
  /** base64 of the chunk. */
  data: z.string().max(Math.ceil((ATTACH_CHUNK * 4) / 3) + 8),
};
const chunkOutput = z.object({ path: z.string(), bytes: z.number() });

export const attachHostMethods = {
  attachment_write: { input: z.object({ cwd: z.string().min(1), ...chunkFields }).strict(), output: chunkOutput },
};

export const attachRpcMethods = {
  attachment_write: { input: z.object({ projectId: z.string().min(1), ...chunkFields }), output: chunkOutput },
};
