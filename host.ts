// TAKT Podium (bb-plugin-takt-podium) — host entry. Runs on the machine that owns the checkout.
//
// Core: takt_call (takt-mcp, one server per project root) and watch_project
// (the daemon's native watcher on <root>/.takt, reported to the server as a
// `changed` signal). Feature handlers live in features/<area>/host.ts.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { experimental_defineHostEntry } from "@get-bb/plugin-sdk/host";
import { hostContract, hostSignals, TAKT_TOOLS } from "./contract.js";
import { callTakt, closeAllMcp, type HostContext } from "./lib/host-lib.js";
import { liveHostHandlers } from "./features/live/host.js";
import { managerHostHandlers } from "./features/manager/host.js";
import { settingsHostHandlers } from "./features/settings/host.js";
import { sweepHostHandlers } from "./features/sweep/host.js";
import { tasksHostHandlers } from "./features/tasks/host.js";
import { updateHostHandlers } from "./features/update/host.js";
import { onboardingHostHandlers } from "./features/onboarding/host.js";
import { advisorHostHandlers } from "./features/advisor/host.js";
import { attachHostHandlers } from "./features/attach/host.js";
import { directorHostHandlers } from "./features/director/host.js";
import { inboxHostHandlers } from "./features/inbox/host.js";
import { workflowsHostHandlers } from "./features/workflows/host.js";
import { langHostHandlers } from "./features/lang/host.js";
import { loadSavedLang } from "./lib/lang-node.js";

// Messages made here use the language the page chose last (lang.json), until it tells again.
loadSavedLang();

const watched = new Map<string, Promise<unknown>>();

function isMeaningfulChange(taktDir: string, path: string): boolean {
  const relative = path.startsWith(taktDir) ? path.slice(taktDir.length).replace(/^\/+/, "") : path;
  if (relative === "" || relative === ".") return false;
  // Every read of tasks.yaml takes tasks.yaml.lock; lock churn is not a change.
  if (/\.lock(?:$|\/)/.test(relative) || /\.tmp(?:$|[-.])/.test(relative) || relative.endsWith("~")) return false;
  return true;
}

async function watchProject(context: HostContext, cwd: string): Promise<boolean> {
  const taktDir = join(cwd, ".takt");
  if (!existsSync(taktDir)) return false;
  if (!watched.has(cwd)) {
    const subscription = context
      .experimental_watch({ rootPath: taktDir, ignoredPaths: [".runtime", "cache", "bb-attachments"], debounceMs: 300, maxWaitMs: 2000 }, async (event) => {
        if (event.kind === "watch-error") return;
        if (event.kind === "changed" && !event.changes.some((change) => isMeaningfulChange(taktDir, change.path))) return;
        await context.experimental_emitSignal("changed", { cwd });
      })
      .catch((error: unknown) => {
        watched.delete(cwd);
        throw error;
      });
    watched.set(cwd, subscription);
  }
  await watched.get(cwd);
  return true;
}

export default experimental_defineHostEntry({
  contract: hostContract,
  experimental_signals: hostSignals,
  handlers: {
    takt_call: ({ cwd, tool, args }, context) => {
      if (!(TAKT_TOOLS as readonly string[]).includes(tool)) throw new Error(`Tool not allowed: ${tool}`);
      return callTakt(cwd, tool, args, context.signal);
    },
    watch_project: async ({ cwd }, context) => ({ watching: await watchProject(context, cwd) }),
    ...tasksHostHandlers(),
    ...settingsHostHandlers(),
    ...liveHostHandlers(),
    ...workflowsHostHandlers(),
    ...managerHostHandlers(),
    ...updateHostHandlers(),
    ...onboardingHostHandlers(),
    ...advisorHostHandlers(),
    ...directorHostHandlers(),
    ...inboxHostHandlers(),
    ...sweepHostHandlers(),
    ...attachHostHandlers(),
    ...langHostHandlers(),
  },
  dispose: async () => {
    closeAllMcp();
    watched.clear();
  },
});
