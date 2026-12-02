import type { RpcHandlersFor } from "../../lib/contract-kit.js";
import type { ServerApi } from "../../lib/server-api.js";
import type { managerRpcMethods } from "./contract.js";

export function managerRpcHandlers(api: ServerApi): RpcHandlersFor<typeof managerRpcMethods> {
  const { host, resolveProject, publishChanged } = api;
  return {
    daemon_status: async ({ projectId }) => {
      const project = await resolveProject(projectId);
      return host.call("daemon_status", { cwd: project.root }, { hostId: project.hostId });
    },
    daemon_start: async ({ projectId }) => {
      const project = await resolveProject(projectId);
      return host.call("daemon_start", { cwd: project.root }, { hostId: project.hostId });
    },
    daemon_stop: async ({ projectId }) => {
      const project = await resolveProject(projectId);
      return host.call("daemon_stop", { cwd: project.root }, { hostId: project.hostId });
    },
    pr_list: async ({ projectId }) => {
      const project = await resolveProject(projectId);
      return host.call("pr_list", { cwd: project.root }, { hostId: project.hostId });
    },
    pr_job_status: async ({ projectId }) => {
      const project = await resolveProject(projectId);
      return host.call("pr_job_status", { cwd: project.root }, { hostId: project.hostId });
    },
    pr_job_start: async ({ projectId, flow }) => {
      const project = await resolveProject(projectId);
      const job = await host.call("pr_job_start", { cwd: project.root, flow }, { hostId: project.hostId });
      publishChanged(project.root);
      return job;
    },
    pr_job_stop: async ({ projectId }) => {
      const project = await resolveProject(projectId);
      const job = await host.call("pr_job_stop", { cwd: project.root }, { hostId: project.hostId });
      publishChanged(project.root);
      return job;
    },
  };
}

/** Background work started once when the plugin loads (optional). */
export function managerSetup(api: ServerApi): void {
  void api;
}
