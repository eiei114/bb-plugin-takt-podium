// お掃除: what TAKT itself leaves behind — old run logs and task leftovers in
// .takt, clones and TAKT-named takt/* branches of finished tasks, and (for the
// whole machine, when asked) temp dirs TAKT's code makes and provider SDK
// generations no longer linked. Files someone else put there are not TAKT's
// and are not offered. A scan lists them with sizes for a chosen range (this
// project or the machine too; older than N days); a run deletes the chosen
// ones after scanning again with the same range (only what that fresh scan
// still finds goes, so nothing in use is touched).
import { z } from "zod";

export const SWEEP_CATEGORIES = ["runs", "leftovers", "clones", "branches", "cache", "temp", "sdk"] as const;
export type SweepCategory = (typeof SWEEP_CATEGORIES)[number];

export const sweepItemSchema = z.object({
  /** Stable across scans: `<category>:<what>`. */
  id: z.string(),
  category: z.enum(SWEEP_CATEGORIES),
  label: z.string(),
  /** Where it is (a path, or a branch name). */
  where: z.string(),
  /** Bytes on disk; null when not measured (branches) or not measurable. */
  bytes: z.number().nullable(),
  /** How many entries it stands for (a temp dir row covers many). */
  count: z.number(),
  /** Last change (ms since epoch); for a row covering many, the newest. */
  touchedAt: z.number().nullable(),
  /** Chosen by default: safe to remove without looking. */
  defaultOn: z.boolean(),
  /** Why it is junk, or why it is not chosen by default. */
  note: z.string().nullable(),
  /** Set when it must not be removed now (in use); the checkbox is disabled. */
  blocked: z.string().nullable(),
});
export type SweepItem = z.infer<typeof sweepItemSchema>;

export const sweepScanSchema = z.object({
  items: z.array(sweepItemSchema),
  /** Scan time (ms since epoch). */
  at: z.number(),
  /** Unfinished TAKT tasks in this project (their clones, runs and branches are left alone). */
  activeTasks: z.number(),
  /** Parts that could not be read; the rest of the scan still counts. */
  warnings: z.array(z.string()),
});
export type SweepScan = z.infer<typeof sweepScanSchema>;

export const sweepRunSchema = z.object({
  removed: z.array(z.string()),
  /** Ids no longer found by the fresh scan, or blocked now. */
  skipped: z.array(z.object({ id: z.string(), reason: z.string() })),
  errors: z.array(z.object({ id: z.string(), error: z.string() })),
});
export type SweepRun = z.infer<typeof sweepRunSchema>;

/** The range to look in. */
const optionFields = {
  /** Also TAKT's things shared by the whole machine: temp dirs TAKT's code makes, old provider SDK generations. */
  machine: z.boolean(),
  /** Only what was last changed more than this many days ago (0: any age past each kind's safety margin). */
  olderThanDays: z.number().int().min(0).max(3650),
};
export type SweepOptions = { machine: boolean; olderThanDays: number };

const cwd = z.string().min(1);
const projectInput = z.object({ projectId: z.string().min(1) });
const ids = z.array(z.string().min(1).max(2000)).min(1).max(5000);

export const sweepHostMethods = {
  sweep_scan: { input: z.object({ cwd, ...optionFields }).strict(), output: sweepScanSchema },
  sweep_run: { input: z.object({ cwd, ...optionFields, ids }).strict(), output: sweepRunSchema },
};

export const sweepRpcMethods = {
  sweep_scan: { input: projectInput.extend(optionFields), output: sweepScanSchema },
  sweep_run: { input: projectInput.extend({ ...optionFields, ids }), output: sweepRunSchema },
};
