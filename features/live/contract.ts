// live: running-run progress, background notifications, token usage and the
// cross-project overview.
//
// host:   live_snapshot (tasks.yaml + runner state of one checkout),
//         live_tail (progress + new provider output of one run),
//         run_usage (tokens / cost recorded for one run)
// server: live_overview (cached state of every TAKT project), live_tail, run_usage
import { z } from "zod";

export const LIVE_CHANGED = "takt-live";

/** Task states that notify the user when a task reaches them. */
export const NOTIFY_STATUSES = ["completed", "failed", "exceeded", "pr_failed"] as const;
export const FAILURE_STATUSES = ["failed", "exceeded", "pr_failed"] as const;

const cwdInput = z.object({ cwd: z.string().min(1) }).strict();
const projectInput = z.object({ projectId: z.string().min(1) });

export const snapshotTaskSchema = z.object({
  name: z.string(),
  status: z.string(),
  runSlug: z.string().nullable(),
  workflow: z.string().nullable(),
  currentStep: z.string().nullable(),
  startedAt: z.string().nullable(),
  /** When the task reached its final state (completed_at), if it has. */
  finishedAt: z.string().nullable(),
  createdAt: z.string().nullable(),
  /** Marked running, but its owner process is gone. */
  stale: z.boolean(),
});
export type SnapshotTask = z.infer<typeof snapshotTaskSchema>;

export const liveSnapshotSchema = z.object({
  /** False when the checkout has no .takt/tasks.yaml. */
  present: z.boolean(),
  tasks: z.array(snapshotTaskSchema),
  runner: z.object({ running: z.boolean(), mode: z.string().nullable() }),
});
export type LiveSnapshot = z.infer<typeof liveSnapshotSchema>;

const tailLineSchema = z.object({
  kind: z.enum(["text", "tool", "result", "info"]),
  text: z.string(),
});
export type TailLine = z.infer<typeof tailLineSchema>;

export const liveTailSchema = z.object({
  /** False when the run directory does not exist. */
  found: z.boolean(),
  progress: z.object({
    status: z.string().nullable(),
    workflow: z.string().nullable(),
    currentStep: z.string().nullable(),
    currentIteration: z.number().nullable(),
    maxSteps: z.number().nullable(),
    phase: z.number().nullable(),
    updatedAt: z.string().nullable(),
  }),
  /**
   * What is being followed: a step's provider-output file (changes when a new
   * step starts), or the runner's log while `takt run` / `takt watch` from this
   * page executes the task (TAKT writes the step file only when the step ends).
   */
  file: z.string().nullable(),
  /** Step of the newest line. */
  step: z.string().nullable(),
  /** Pass back as `offset` to read only what was appended since. */
  offset: z.number(),
  /** True when the file was replaced or the start was skipped (reset the view). */
  reset: z.boolean(),
  /** Seconds since the file last changed; null with no file. */
  idleSeconds: z.number().nullable(),
  lines: z.array(tailLineSchema),
});
export type LiveTail = z.infer<typeof liveTailSchema>;

const usageTotalsSchema = z.object({
  inputTokens: z.number(),
  outputTokens: z.number(),
  cachedInputTokens: z.number(),
  /** Estimated USD; null when TAKT recorded no estimate (not zero). */
  costUsd: z.number().nullable(),
});

export const runUsageSchema = z.object({
  recorded: z.boolean(),
  source: z.enum(["monitor", "usage-events-phase", "usage-events"]).nullable(),
  totals: usageTotalsSchema,
  byStep: z.array(usageTotalsSchema.extend({ step: z.string(), model: z.string(), calls: z.number().nullable() })),
  /** Phase-level records without usage (not counted as zero). */
  missingCalls: z.number(),
});
export type RunUsageData = z.infer<typeof runUsageSchema>;

export const liveHostMethods = {
  live_snapshot: { input: cwdInput, output: liveSnapshotSchema, experimental_retryable: true },
  live_tail: {
    input: z
      .object({
        cwd: z.string().min(1),
        runSlug: z.string().min(1),
        file: z.string().nullable(),
        offset: z.number().int().min(0),
        step: z.string().nullable().optional(),
      })
      .strict(),
    output: liveTailSchema,
    experimental_retryable: true,
  },
  run_usage: { input: z.object({ cwd: z.string().min(1), runSlug: z.string().min(1) }).strict(), output: runUsageSchema, experimental_retryable: true },
};

export const overviewProjectSchema = z.object({
  id: z.string(),
  name: z.string(),
  root: z.string(),
  running: z.number(),
  pending: z.number(),
  failed: z.number(),
  completed: z.number(),
  stale: z.number(),
  runnerRunning: z.boolean(),
  runnerMode: z.string().nullable(),
  /** Newest start / finish among the tasks. */
  latestAt: z.string().nullable(),
  latestName: z.string().nullable(),
  latestStatus: z.string().nullable(),
  /** The currently running tasks (name and step). */
  runningTasks: z.array(z.object({ name: z.string(), step: z.string().nullable() })),
  /** Failed, exceeded or pr_failed tasks from the last 7 days, newest first. */
  recentFailures: z.array(z.object({ name: z.string(), status: z.string(), at: z.string() })),
  /** Set when the last refresh of this project failed; the numbers are then the last known ones. */
  error: z.string().nullable(),
  /** The computer it is on, when it is another one (through Peers); null on this one. */
  machine: z.string().nullable().default(null),
});
export type OverviewProject = z.infer<typeof overviewProjectSchema>;

export const liveRpcMethods = {
  live_overview: {
    input: z.object({ refresh: z.boolean().optional(), /** Only this computer's own part, without other computers' (what one computer asks another). */ localOnly: z.boolean().optional() }),
    output: z.object({ projects: z.array(overviewProjectSchema), updatedAt: z.string().nullable() }),
  },
  live_tail: {
    input: projectInput.extend({
      runSlug: z.string().min(1),
      file: z.string().nullable(),
      offset: z.number().int().min(0),
      /** The `step` of the previous answer, so a step change is marked. */
      step: z.string().nullable().optional(),
    }),
    output: liveTailSchema,
  },
  run_usage: { input: projectInput.extend({ runSlug: z.string().min(1) }), output: runUsageSchema },
};
