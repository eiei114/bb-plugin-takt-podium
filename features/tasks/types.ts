import type { Json } from "../../lib/ui";

/** A task as the page knows it: takt-mcp's list entry plus what `takt list --format json` adds. */
export interface TaskItem extends Json {
  name: string;
  status: string;
  summary?: string;
  workflow?: string;
  runSlug?: string;
  currentStep?: string;
  startedAt?: string;
  createdAt?: string;
  branch?: string;
  worktreePath?: string;
  prUrl?: string;
  issueNumber?: number;
  baseBranch?: string;
  /** false when the task runs in the project checkout instead of its own worktree. */
  worktree?: boolean;
  goalId?: string;
  failure?: string;
  mergeTask?: boolean;
  exceededMaxSteps?: number;
  exceededCurrentIteration?: number;
}

export type TaskKindName = "pending" | "running" | "completed" | "failed" | "exceeded" | "pr_failed";

export function taskKind(task: TaskItem): TaskKindName {
  return task.status as TaskKindName;
}
