import type { RpcHandlersFor } from "../../lib/contract-kit.js";
import type { ServerApi } from "../../lib/server-api.js";
import type { attachRpcMethods } from "./contract.js";

export function attachRpcHandlers(api: ServerApi): RpcHandlersFor<typeof attachRpcMethods> {
  const { host, resolveProject } = api;
  return {
    attachment_write: async ({ projectId, ...chunk }) => {
      const project = await resolveProject(projectId);
      return host.call("attachment_write", { cwd: project.root, ...chunk }, { hostId: project.hostId });
    },
  };
}
