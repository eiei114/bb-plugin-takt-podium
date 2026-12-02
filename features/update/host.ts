import type { HostHandlersFor } from "../../lib/contract-kit.js";
import type { updateHostMethods } from "./contract.js";
import { sdkJob, sdkStart, sdkStatus, updateChangelog, updateCheck, updateJob, updateStart, updateStatus } from "./update-host.js";

export function updateHostHandlers(): HostHandlersFor<typeof updateHostMethods> {
  return {
    update_status: ({ cwd }, context) => updateStatus(cwd, context),
    update_check: ({ cwd, refresh }, context) => updateCheck(cwd, refresh, context),
    update_changelog: ({ cwd, from, to }, context) => updateChangelog(cwd, from, to, context),
    update_start: (input, context) => updateStart(input, context),
    update_job: ({ cwd }, context) => updateJob(cwd, context),
    sdk_status: () => sdkStatus(),
    sdk_start: ({ provider, action }, context) => sdkStart({ provider, action }, context),
    sdk_job: ({ provider }, context) => sdkJob(provider, context),
  };
}
