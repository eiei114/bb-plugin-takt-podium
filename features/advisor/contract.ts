// advisor: the manager's review of pending tasks before `takt run`.
//
// People write tasks loosely. Before they run, a detached job on the project's
// machine asks TAKT's assistant provider (the one its conversation mode uses)
// to review the queue as TAKT's manager would: the best workflow, concerns,
// a split, the execution order. Each task that needs it is rewritten with
// TAKT's own /go summary prompt. Nothing changes until the user applies it.
import { z } from "zod";

const splitPartSchema = z.object({ title: z.string(), instruction: z.string().min(1) });

export const advisorRecommendationSchema = z.object({
  workflow: z.string().nullable(),
  workflowReason: z.string(),
  /** The rewritten order, or null when the task is already specific (or the rewrite failed). */
  instruction: z.string().nullable(),
  concerns: z.array(z.string()),
  split: z.array(splitPartSchema).nullable(),
});
export type AdvisorRecommendation = z.infer<typeof advisorRecommendationSchema>;

export const advisorTaskSchema = z.object({
  name: z.string(),
  /** Hash of the instruction and workflow the review saw. */
  fingerprint: z.string(),
  status: z.enum(["waiting", "analyzing", "rewriting", "done", "error"]),
  error: z.string().nullable(),
  original: z.object({ instruction: z.string(), workflow: z.string().nullable() }),
  recommendation: advisorRecommendationSchema.nullable(),
  applied: z.boolean(),
  dismissed: z.boolean(),
  /** On read: the task is no longer pending (it ran or was deleted). */
  gone: z.boolean(),
  /** On read: its instruction or workflow changed since the review. */
  stale: z.boolean(),
});
export type AdvisorTask = z.infer<typeof advisorTaskSchema>;

export const advisorResultSchema = z.object({
  startedAt: z.string().nullable(),
  updatedAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
  phase: z.enum(["analyzing", "rewriting", "done", "failed"]),
  provider: z.string().nullable(),
  model: z.string().nullable(),
  error: z.string().nullable(),
  notes: z.array(z.string()),
  /** Recommended order of the reviewed tasks, when it differs from the queue. */
  order: z.array(z.string()).nullable(),
  tasks: z.array(advisorTaskSchema),
});
export type AdvisorResult = z.infer<typeof advisorResultSchema>;

export const advisorStateSchema = z.object({
  running: z.boolean(),
  result: advisorResultSchema.nullable(),
  /** Pending tasks a person wrote with no current review (never reviewed, or changed since). */
  unreviewed: z.array(z.string()),
  /** Pending tasks a person wrote, in queue order. */
  pending: z.array(z.string()),
  /** The job's last output lines, for a failed run. */
  log: z.array(z.string()),
});
export type AdvisorState = z.infer<typeof advisorStateSchema>;

const actionResultSchema = z.object({ ok: z.boolean(), message: z.string() });

const names = z.array(z.string().min(1)).nullable();
const applyFields = {
  name: z.string().min(1),
  /** New order text; null keeps the current one. */
  instruction: z.string().min(1).nullable(),
  /** New workflow; null keeps the current one. */
  workflow: z.string().min(1).nullable(),
};
const splitFields = { name: z.string().min(1), parts: z.array(splitPartSchema).min(2).max(8), workflow: z.string().min(1).nullable() };

const cwd = z.string().min(1);
export const advisorHostMethods = {
  advisor_state: { input: z.object({ cwd }).strict(), output: advisorStateSchema, experimental_retryable: true },
  advisor_start: { input: z.object({ cwd, names }).strict(), output: z.object({ started: z.boolean(), queued: z.boolean(), message: z.string() }) },
  advisor_stop: { input: z.object({ cwd }).strict(), output: actionResultSchema },
  advisor_apply: { input: z.object({ cwd, ...applyFields }).strict(), output: actionResultSchema },
  advisor_split: { input: z.object({ cwd, ...splitFields }).strict(), output: actionResultSchema },
  advisor_reorder: { input: z.object({ cwd, order: z.array(z.string().min(1)).min(2) }).strict(), output: actionResultSchema },
  advisor_dismiss: { input: z.object({ cwd, name: z.string().min(1) }).strict(), output: actionResultSchema },
};

const projectId = z.string().min(1);
export const advisorRpcMethods = {
  advisor_state: { input: z.object({ projectId }).strict(), output: advisorStateSchema },
  advisor_start: { input: z.object({ projectId, names }).strict(), output: advisorHostMethods.advisor_start.output },
  advisor_stop: { input: z.object({ projectId }).strict(), output: actionResultSchema },
  advisor_apply: { input: z.object({ projectId, ...applyFields }).strict(), output: actionResultSchema },
  advisor_split: { input: z.object({ projectId, ...splitFields }).strict(), output: actionResultSchema },
  advisor_reorder: { input: z.object({ projectId, order: z.array(z.string().min(1)).min(2) }).strict(), output: actionResultSchema },
  advisor_dismiss: { input: z.object({ projectId, name: z.string().min(1) }).strict(), output: actionResultSchema },
};
