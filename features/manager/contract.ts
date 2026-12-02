// Manager tab: the manager daemon (status / start / stop), and the PR flows
// (`gh pr list`, `takt merge`, `takt caccia`) run as detached jobs.
// Goals themselves go through the core takt_call RPC (takt-mcp goal tools).
import { z } from "zod";
import { tr } from "../../lib/lang.js";

export const daemonStatusSchema = z.object({
  running: z.boolean(),
  resident: z.boolean(),
  pid: z.number().nullable(),
  version: z.string().nullable(),
  /** When the daemon process started (ISO), if known. */
  startedAt: z.string().nullable(),
  /** Last lines of the output of a daemon this plugin started with `takt daemon --resident`. */
  log: z.array(z.string()),
});
export type DaemonStatus = z.infer<typeof daemonStatusSchema>;

export const prJobSchema = z.object({
  running: z.boolean(),
  /** What the job runs, such as "merge #12" or "caccia #12". */
  mode: z.string().nullable(),
  pid: z.number().nullable(),
  startedAt: z.string().nullable(),
  exitCode: z.number().nullable(),
  tail: z.array(z.string()),
});
export type PrJob = z.infer<typeof prJobSchema>;

export const prItemSchema = z.object({
  number: z.number(),
  title: z.string(),
  author: z.string(),
  headRefName: z.string(),
  baseRefName: z.string(),
  isDraft: z.boolean(),
  labels: z.array(z.string()),
  reviewDecision: z.string(),
  mergeable: z.string(),
  /** Roll-up of the PR's checks. */
  checks: z.enum(["success", "failure", "pending", "none"]),
  updatedAt: z.string(),
  url: z.string(),
  /** Opened by the signed-in gh user. */
  mine: z.boolean().default(false),
  /** CodeRabbit's latest review: changes requested, comments, or approved. */
  coderabbit: z.enum(["changes", "commented", "approved"]).nullable().default(null),
  /** Worth picking first: yours, or CodeRabbit has comments to address. */
  recommended: z.boolean().default(false),
});
export type PrItem = z.infer<typeof prItemSchema>;

/** Values go to the takt CLI as arguments; none may look like an option. */
const plain = z.string().trim().min(1).max(200).refine((value) => !value.startsWith("-"), { error: () => tr("先頭に「-」は使えません", "Cannot start with \"-\"") });

export const MERGE_WORKFLOWS = ["merge-prepare", "merge-review", "merge-review-fix", "merge-review-fix-simple", "merge-review-ci"] as const;

export const prFlowSchema = z.discriminatedUnion("flow", [
  z.object({
    flow: z.literal("merge"),
    /** A PR number, which ignores every selection condition. */
    pr: z.number().int().positive().optional(),
    /** AI selection text (used when no number is given). */
    text: z.string().trim().min(1).max(2000).optional(),
    author: plain.optional(),
    labels: z.array(plain).max(10).default([]),
    base: plain.optional(),
    head: plain.optional(),
    managedByTakt: z.boolean().default(false),
    includeForks: z.boolean().default(false),
    includeDraft: z.boolean().default(false),
    workflow: z.enum(MERGE_WORKFLOWS).optional(),
    concurrency: z.number().int().min(1).max(8).optional(),
  }),
  z.object({ flow: z.literal("caccia"), pr: z.number().int().positive() }),
]);
export type PrFlow = z.infer<typeof prFlowSchema>;

const cwdInput = z.object({ cwd: z.string().min(1) }).strict();
const projectInput = z.object({ projectId: z.string().min(1) });

export const managerHostMethods = {
  daemon_status: { input: cwdInput, output: daemonStatusSchema, experimental_retryable: true },
  daemon_start: { input: cwdInput, output: daemonStatusSchema },
  daemon_stop: { input: cwdInput, output: z.object({ status: daemonStatusSchema, output: z.string() }).strict() },
  pr_list: {
    input: cwdInput,
    output: z.object({ prs: z.array(prItemSchema), error: z.string().nullable() }).strict(),
    experimental_retryable: true,
  },
  pr_job_status: { input: cwdInput, output: prJobSchema, experimental_retryable: true },
  pr_job_start: { input: z.object({ cwd: z.string().min(1), flow: prFlowSchema }).strict(), output: prJobSchema },
  pr_job_stop: { input: cwdInput, output: prJobSchema },
};

export const managerRpcMethods = {
  daemon_status: { input: projectInput, output: daemonStatusSchema },
  daemon_start: { input: projectInput, output: daemonStatusSchema },
  daemon_stop: { input: projectInput, output: z.object({ status: daemonStatusSchema, output: z.string() }) },
  pr_list: { input: projectInput, output: z.object({ prs: z.array(prItemSchema), error: z.string().nullable() }) },
  pr_job_status: { input: projectInput, output: prJobSchema },
  pr_job_start: { input: projectInput.extend({ flow: prFlowSchema }), output: prJobSchema },
  pr_job_stop: { input: projectInput, output: prJobSchema },
};
