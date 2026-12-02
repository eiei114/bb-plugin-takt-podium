import type { RpcHandlersFor } from "../../lib/contract-kit.js";
import type { ServerApi } from "../../lib/server-api.js";
import type { tasksRpcMethods } from "./contract.js";

export function tasksRpcHandlers(api: ServerApi): RpcHandlersFor<typeof tasksRpcMethods> {
  const { host, resolveProject, publishChanged } = api;
  return {
    runner_status: async ({ projectId }) => {
      const project = await resolveProject(projectId);
      return host.call("runner_status", { cwd: project.root }, { hostId: project.hostId });
    },
    runner_start: async ({ projectId, mode, ignoreExceed }) => {
      const project = await resolveProject(projectId);
      const status = await host.call("runner_start", { cwd: project.root, mode, ...(ignoreExceed ? { ignoreExceed } : {}) }, { hostId: project.hostId });
      publishChanged(project.root);
      return status;
    },
    runner_stop: async ({ projectId }) => {
      const project = await resolveProject(projectId);
      const status = await host.call("runner_stop", { cwd: project.root }, { hostId: project.hostId });
      publishChanged(project.root);
      return status;
    },
    list_action: async ({ projectId, action, branch }) => {
      const project = await resolveProject(projectId);
      const result = await host.call("list_action", { cwd: project.root, action, branch }, { hostId: project.hostId });
      publishChanged(project.root);
      return result;
    },
    task_branches: async ({ projectId }) => {
      const project = await resolveProject(projectId);
      return host.call("task_branches", { cwd: project.root }, { hostId: project.hostId });
    },

    task_action: async ({ projectId, name, kind, action }) => {
      const project = await resolveProject(projectId);
      const result = await host.call("task_action", { cwd: project.root, name, kind, action }, { hostId: project.hostId });
      publishChanged(project.root);
      return result;
    },
    requeue_options: async ({ projectId, name, workflow }) => {
      const project = await resolveProject(projectId);
      return host.call("requeue_options", { cwd: project.root, name, ...(workflow ? { workflow } : {}) }, { hostId: project.hostId });
    },
    requeue: async ({ projectId, name, workflow, startOptionId, note }) => {
      const project = await resolveProject(projectId);
      const result = await host.call(
        "requeue",
        { cwd: project.root, name, startOptionId, ...(workflow ? { workflow } : {}), ...(note ? { note } : {}) },
        { hostId: project.hostId },
      );
      publishChanged(project.root);
      return result;
    },
    instruct: async ({ projectId, name, kind, instruction }) => {
      const project = await resolveProject(projectId);
      const result = await host.call("instruct", { cwd: project.root, name, kind, instruction }, { hostId: project.hostId });
      publishChanged(project.root);
      return result;
    },
    order_read: async ({ projectId, name, kind }) => {
      const project = await resolveProject(projectId);
      return host.call("order_read", { cwd: project.root, name, kind }, { hostId: project.hostId });
    },
    order_write: async ({ projectId, name, text }) => {
      const project = await resolveProject(projectId);
      const result = await host.call("order_write", { cwd: project.root, name, text }, { hostId: project.hostId });
      publishChanged(project.root);
      return result;
    },
    diff_files: async ({ projectId, name, kind }) => {
      const project = await resolveProject(projectId);
      return host.call("diff_files", { cwd: project.root, name, kind }, { hostId: project.hostId });
    },
    diff_file: async ({ projectId, name, kind, path, uncommitted }) => {
      const project = await resolveProject(projectId);
      return host.call("diff_file", { cwd: project.root, name, kind, path, ...(uncommitted ? { uncommitted } : {}) }, { hostId: project.hostId });
    },
    run_trace: async ({ projectId, runSlug, worktreePath }) => {
      const project = await resolveProject(projectId);
      return host.call("run_trace", { cwd: project.root, runSlug, ...(worktreePath ? { worktreePath } : {}) }, { hostId: project.hostId });
    },
    pr_preview: async ({ projectId, name, kind }) => {
      const project = await resolveProject(projectId);
      return host.call("pr_preview", { cwd: project.root, name, kind }, { hostId: project.hostId });
    },
    task_job_start: async ({ projectId, name, kind, action, branch }) => {
      const project = await resolveProject(projectId);
      const job = await host.call("task_job_start", { cwd: project.root, name, kind, action, ...(branch ? { branch } : {}) }, { hostId: project.hostId });
      publishChanged(project.root);
      return job;
    },
    task_job_status: async ({ projectId, name }) => {
      const project = await resolveProject(projectId);
      return host.call("task_job_status", { cwd: project.root, name }, { hostId: project.hostId });
    },
    task_job_stop: async ({ projectId, name }) => {
      const project = await resolveProject(projectId);
      const job = await host.call("task_job_stop", { cwd: project.root, name }, { hostId: project.hostId });
      publishChanged(project.root);
      return job;
    },
  };
}
