// The one host contract: core methods plus every feature's host methods.
//
// host.ts runs on the machine that owns a project's checkout (the daemon's
// host worker), so everything that touches the checkout lives there. Feature
// methods are declared in features/<area>/contract.ts and gathered here.
import { defineRpcContract, type ExperimentalHostSignals } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { advisorHostMethods } from "./features/advisor/contract.js";
import { attachHostMethods } from "./features/attach/contract.js";
import { directorHostMethods } from "./features/director/contract.js";
import { inboxHostMethods } from "./features/inbox/contract.js";
import { liveHostMethods } from "./features/live/contract.js";
import { managerHostMethods } from "./features/manager/contract.js";
import { settingsHostMethods } from "./features/settings/contract.js";
import { sweepHostMethods } from "./features/sweep/contract.js";
import { langHostMethods } from "./features/lang/contract.js";
import { tasksHostMethods } from "./features/tasks/contract.js";
import { updateHostMethods } from "./features/update/contract.js";
import { onboardingHostMethods } from "./features/onboarding/contract.js";
import { workflowsHostMethods } from "./features/workflows/contract.js";

export * from "./features/settings/contract.js";
export * from "./features/tasks/contract.js";

/** takt-mcp tools the page may call through takt_call. Everything else is refused on the host. */
export const TAKT_TOOLS = [
  "takt_list_tasks",
  "takt_get_run",
  "takt_enqueue_task",
  "takt_tell_run",
  "takt_cleanup_tasks",
  "takt_list_workflows",
  "takt_get_workflow",
  "takt_list_runtime_assignments",
  "takt_list_goals",
  "takt_get_goal",
  "takt_create_goal",
  "takt_list_goal_proposals",
  "takt_get_goal_proposal",
  "takt_create_goal_proposal",
  "takt_approve_goal_proposal",
  "takt_reject_goal_proposal",
  "takt_list_goal_questions",
  "takt_get_goal_question",
  "takt_answer_goal_question",
  "takt_ask_goal_question",
  "takt_withdraw_goal_question",
  "takt_check_goal_completion",
  "takt_complete_goal",
  "takt_reopen_goal",
  "takt_update_goal_branches",
  "takt_enqueue_goal_task",
  "takt_requeue_goal_task",
  "takt_retry_goal_task",
  "takt_stop_goal_task",
  "takt_remove_goal_task",
  "takt_merge_goal_task",
  "takt_merge_goal_pr",
  "takt_get_goal_diff",
  "takt_get_goal_history",
  "takt_get_goal_relation",
  "takt_list_goal_work_log",
  "takt_record_goal_work_log",
  "takt_notify_goal",
  "takt_list_standalone_inquiries",
  "takt_withdraw_standalone_inquiry",
] as const;
export type TaktTool = (typeof TAKT_TOOLS)[number];

export const hostSignals = {
  changed: { payload: z.object({ cwd: z.string() }).strict() },
} satisfies ExperimentalHostSignals;

const cwdInput = z.object({ cwd: z.string().min(1) }).strict();

export const coreHostMethods = {
  takt_call: {
    input: z.object({ cwd: z.string().min(1), tool: z.enum(TAKT_TOOLS), args: z.record(z.string(), z.unknown()) }).strict(),
    output: z.object({ ok: z.boolean(), text: z.string() }).strict(),
  },
  watch_project: { input: cwdInput, output: z.object({ watching: z.boolean() }).strict() },
};

export const hostContract = defineRpcContract({
  ...coreHostMethods,
  ...tasksHostMethods,
  ...settingsHostMethods,
  ...liveHostMethods,
  ...workflowsHostMethods,
  ...managerHostMethods,
  ...updateHostMethods,
  ...onboardingHostMethods,
  ...advisorHostMethods,
  ...directorHostMethods,
  ...inboxHostMethods,
  ...sweepHostMethods,
  ...attachHostMethods,
  ...langHostMethods,
});
