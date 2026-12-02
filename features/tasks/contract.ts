// Tasks: the takt run / watch runner, `takt list` branch actions, and the
// branch / failure details `takt list --format json` adds to takt-mcp's list.
//
// Per-task actions fall in three groups on the host:
//   - takt list CLI jobs (try / merge / sync)         -> task_job_*  (detached, survive the worker)
//   - TAKT internals run in a child node process      -> task_action, requeue_*, instruct, order_*, pr_preview, task_job_* (create_pr, pull)
//   - plain git reads                                  -> diff_files, diff_file
import { z } from "zod";

export const LIST_ACTIONS = ["diff", "sync", "try", "merge", "delete"] as const;
export type ListAction = (typeof LIST_ACTIONS)[number];

export const TASK_KINDS = ["pending", "running", "completed", "failed", "exceeded", "pr_failed"] as const;
export type TaskKind = (typeof TASK_KINDS)[number];

export const taskBranchSchema = z.object({
  name: z.string(),
  kind: z.string(),
  branch: z.string().nullable(),
  worktreePath: z.string().nullable(),
  /** First lines of the recorded failure, when the task failed. */
  failure: z.string().nullable(),
  /** PR recorded by TAKT (auto PR or Create PR). */
  prUrl: z.string().nullable().default(null),
  issueNumber: z.number().nullable().default(null),
  /** Saved task settings; null when the record has none. */
  worktree: z.boolean().nullable().default(null),
  baseBranch: z.string().nullable().default(null),
  workflow: z.string().nullable().default(null),
  exceededMaxSteps: z.number().nullable().default(null),
  exceededCurrentIteration: z.number().nullable().default(null),
});
export type TaskBranch = z.infer<typeof taskBranchSchema>;

export const runnerStatusSchema = z.object({
  running: z.boolean(),
  mode: z.string().nullable(),
  pid: z.number().nullable(),
  startedAt: z.string().nullable(),
  exitCode: z.number().nullable(),
  /** Last lines of the runner's output, newest last. */
  tail: z.array(z.string()),
  /**
   * Who holds TAKT's project execution lock (.takt/execution.lock) when not this
   * page's runner: the TAKT daemon's worker running goal tasks, or a takt run /
   * watch started elsewhere. TAKT refuses another run / watch meanwhile.
   */
  lock: z
    .object({ kind: z.string(), pid: z.number(), holder: z.enum(["daemon", "run", "watch", "other"]), command: z.string().nullable() })
    .nullable()
    .default(null),
});
export type RunnerStatus = z.infer<typeof runnerStatusSchema>;

/** The result of one task action. `ok: false` carries TAKT's reason in `message`. */
export const taskResultSchema = z.object({
  ok: z.boolean(),
  message: z.string(),
  url: z.string().nullable(),
  /** Extra output (warnings, TAKT's own log lines). */
  output: z.string(),
});
export type TaskResult = z.infer<typeof taskResultSchema>;

export const JOB_ACTIONS = ["try", "merge", "sync", "create_pr", "pull"] as const;
export type JobAction = (typeof JOB_ACTIONS)[number];

export const taskJobSchema = z.object({
  running: z.boolean(),
  action: z.string().nullable(),
  startedAt: z.string().nullable(),
  exitCode: z.number().nullable(),
  /** Last lines of output, without the plugin's own markers. */
  output: z.string(),
  /** Parsed outcome of a finished create_pr / pull job. */
  result: taskResultSchema.nullable(),
});
export type TaskJob = z.infer<typeof taskJobSchema>;

export const requeueOptionSchema = z.object({
  id: z.string(),
  label: z.string(),
  path: z.string(),
  selectable: z.boolean(),
  description: z.string().nullable(),
});
export type RequeueOption = z.infer<typeof requeueOptionSchema>;

export const requeueOptionsSchema = z.object({
  /** Workflow the choices were built for (the task's own unless another was asked for). */
  workflow: z.string(),
  previousWorkflow: z.string().nullable(),
  failedStep: z.string().nullable(),
  options: z.array(requeueOptionSchema),
  defaultId: z.string().nullable(),
  /** Why resuming is not possible, when TAKT says so. */
  resumeFailureReason: z.string().nullable(),
  /** Set when the choices could not be built (the reason; the page shows it). */
  error: z.string().nullable(),
});
export type RequeueOptions = z.infer<typeof requeueOptionsSchema>;

export const diffFileSchema = z.object({
  path: z.string(),
  /** git status letter: A, M, D, R, C, T, ?  */
  status: z.string(),
  additions: z.number().nullable(),
  deletions: z.number().nullable(),
});
export type DiffFile = z.infer<typeof diffFileSchema>;

export const diffFilesSchema = z.object({
  base: z.string().nullable(),
  branch: z.string().nullable(),
  /** Where git ran: the project checkout, or the task's own worktree. */
  source: z.enum(["root", "worktree"]).nullable(),
  files: z.array(diffFileSchema),
  /** Changes not committed in the task's worktree. */
  uncommitted: z.array(diffFileSchema),
  note: z.string().nullable(),
});
export type DiffFiles = z.infer<typeof diffFilesSchema>;

export const prPreviewSchema = z.object({
  supported: z.boolean(),
  reason: z.string().nullable(),
  branch: z.string().nullable(),
  base: z.string().nullable(),
  title: z.string(),
  body: z.string(),
  files: z.array(z.string()),
  /** PR already recorded or found for the branch (pr_failed retries reuse it). */
  existingPrUrl: z.string().nullable(),
  draft: z.boolean().nullable(),
});
export type PrPreview = z.infer<typeof prPreviewSchema>;

const cwdInput = z.object({ cwd: z.string().min(1) }).strict();
const projectInput = z.object({ projectId: z.string().min(1) });
const taskRef = { name: z.string().min(1), kind: z.enum(TASK_KINDS) };

export const TASK_ACTIONS = ["stop", "force_fail", "requeue_exceeded", "delete"] as const;
export type TaskAction = (typeof TASK_ACTIONS)[number];

export const orderSchema = z.object({
  /** order.md text; null when the task has none on disk. */
  text: z.string().nullable(),
  /** Pending tasks with a task directory can be edited. */
  editable: z.boolean(),
  note: z.string().nullable(),
});
export type TaskOrder = z.infer<typeof orderSchema>;

export const traceSchema = z.object({
  text: z.string().nullable(),
  truncated: z.boolean(),
});

export const tasksHostMethods = {
  runner_status: { input: cwdInput, output: runnerStatusSchema, experimental_retryable: true },
  runner_start: {
    input: z.object({ cwd: z.string().min(1), mode: z.enum(["run", "watch"]), ignoreExceed: z.boolean().optional() }).strict(),
    output: runnerStatusSchema,
  },
  runner_stop: { input: cwdInput, output: runnerStatusSchema },
  list_action: {
    input: z.object({ cwd: z.string().min(1), action: z.enum(LIST_ACTIONS), branch: z.string().min(1) }).strict(),
    output: z.object({ exitCode: z.number(), output: z.string() }).strict(),
  },
  task_branches: { input: cwdInput, output: z.object({ tasks: z.array(taskBranchSchema) }).strict(), experimental_retryable: true },
  task_action: { input: z.object({ cwd: z.string().min(1), ...taskRef, action: z.enum(TASK_ACTIONS) }).strict(), output: taskResultSchema },
  requeue_options: {
    input: z.object({ cwd: z.string().min(1), name: z.string().min(1), workflow: z.string().min(1).optional() }).strict(),
    output: requeueOptionsSchema,
  },
  requeue: {
    input: z.object({
      cwd: z.string().min(1),
      name: z.string().min(1),
      workflow: z.string().min(1).optional(),
      startOptionId: z.string().min(1),
      note: z.string().max(20_000).optional(),
    }).strict(),
    output: taskResultSchema,
  },
  instruct: {
    input: z.object({ cwd: z.string().min(1), ...taskRef, instruction: z.string().trim().min(1).max(50_000) }).strict(),
    output: taskResultSchema,
  },
  order_read: { input: z.object({ cwd: z.string().min(1), ...taskRef }).strict(), output: orderSchema },
  order_write: {
    input: z.object({ cwd: z.string().min(1), name: z.string().min(1), text: z.string().min(1).max(131_072) }).strict(),
    output: taskResultSchema,
  },
  diff_files: { input: z.object({ cwd: z.string().min(1), ...taskRef }).strict(), output: diffFilesSchema },
  diff_file: {
    input: z.object({ cwd: z.string().min(1), ...taskRef, path: z.string().min(1), uncommitted: z.boolean().optional() }).strict(),
    output: z.object({ patch: z.string(), truncated: z.boolean() }).strict(),
  },
  run_trace: {
    input: z.object({ cwd: z.string().min(1), runSlug: z.string().min(1), worktreePath: z.string().min(1).optional() }).strict(),
    output: traceSchema,
  },
  pr_preview: { input: z.object({ cwd: z.string().min(1), ...taskRef }).strict(), output: prPreviewSchema },
  task_job_start: {
    input: z.object({ cwd: z.string().min(1), ...taskRef, action: z.enum(JOB_ACTIONS), branch: z.string().min(1).optional() }).strict(),
    output: taskJobSchema,
  },
  task_job_status: { input: z.object({ cwd: z.string().min(1), name: z.string().min(1) }).strict(), output: taskJobSchema, experimental_retryable: true },
  task_job_stop: { input: z.object({ cwd: z.string().min(1), name: z.string().min(1) }).strict(), output: taskJobSchema },
};

export const tasksRpcMethods = {
  runner_status: { input: projectInput, output: runnerStatusSchema },
  runner_start: { input: projectInput.extend({ mode: z.enum(["run", "watch"]), ignoreExceed: z.boolean().optional() }), output: runnerStatusSchema },
  runner_stop: { input: projectInput, output: runnerStatusSchema },
  list_action: {
    input: projectInput.extend({ action: z.enum(LIST_ACTIONS), branch: z.string().min(1) }),
    output: z.object({ exitCode: z.number(), output: z.string() }),
  },
  task_branches: { input: projectInput, output: z.object({ tasks: z.array(taskBranchSchema) }) },
  task_action: { input: projectInput.extend({ ...taskRef, action: z.enum(TASK_ACTIONS) }), output: taskResultSchema },
  requeue_options: { input: projectInput.extend({ name: z.string().min(1), workflow: z.string().min(1).optional() }), output: requeueOptionsSchema },
  requeue: {
    input: projectInput.extend({
      name: z.string().min(1),
      workflow: z.string().min(1).optional(),
      startOptionId: z.string().min(1),
      note: z.string().max(20_000).optional(),
    }),
    output: taskResultSchema,
  },
  instruct: { input: projectInput.extend({ ...taskRef, instruction: z.string().trim().min(1).max(50_000) }), output: taskResultSchema },
  order_read: { input: projectInput.extend(taskRef), output: orderSchema },
  order_write: { input: projectInput.extend({ name: z.string().min(1), text: z.string().min(1).max(131_072) }), output: taskResultSchema },
  diff_files: { input: projectInput.extend(taskRef), output: diffFilesSchema },
  diff_file: {
    input: projectInput.extend({ ...taskRef, path: z.string().min(1), uncommitted: z.boolean().optional() }),
    output: z.object({ patch: z.string(), truncated: z.boolean() }),
  },
  run_trace: { input: projectInput.extend({ runSlug: z.string().min(1), worktreePath: z.string().min(1).optional() }), output: traceSchema },
  pr_preview: { input: projectInput.extend(taskRef), output: prPreviewSchema },
  task_job_start: { input: projectInput.extend({ ...taskRef, action: z.enum(JOB_ACTIONS), branch: z.string().min(1).optional() }), output: taskJobSchema },
  task_job_status: { input: projectInput.extend({ name: z.string().min(1) }), output: taskJobSchema },
  task_job_stop: { input: projectInput.extend({ name: z.string().min(1) }), output: taskJobSchema },
};
