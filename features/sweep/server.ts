import type { RpcHandlersFor } from "../../lib/contract-kit.js";
import type { ServerApi } from "../../lib/server-api.js";
import type { sweepRpcMethods } from "./contract.js";

export function sweepRpcHandlers(api: ServerApi): RpcHandlersFor<typeof sweepRpcMethods> {
  const { host, resolveProject, publishChanged } = api;
  return {
    sweep_scan: async ({ projectId, machine, olderThanDays }) => {
      const project = await resolveProject(projectId);
      return host.call("sweep_scan", { cwd: project.root, machine, olderThanDays }, { hostId: project.hostId });
    },
    sweep_run: async ({ projectId, machine, olderThanDays, ids }) => {
      const project = await resolveProject(projectId);
      const result = await host.call("sweep_run", { cwd: project.root, machine, olderThanDays, ids }, { hostId: project.hostId });
      publishChanged(project.root);
      return result;
    },
  };
}
