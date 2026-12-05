// The director's and manager's reasoning effort, set from the page.
//
// The effort is a runtime.yaml profile of the plugin's own (see
// lib/role-effort.mjs for where and why); the bridge reports what TAKT
// resolves, and checks it again after a write (the old file is put back when
// TAKT can no longer resolve the role).
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import * as yaml from "yaml";
import type { HostContext } from "../../lib/host-lib.js";
import { effortSpec, readRoleEffort, roleLayerFile, taktConfigDirectory, writeRoleEffort } from "../../lib/role-effort.mjs";
import { tr } from "../../lib/lang.js";
import { validateRuntimeText } from "../settings/runtime-host.js";
import { runDirectorBridge } from "./bridge.js";
import type { DirectorOverview } from "./contract.js";

type Role = "director" | "manager";

const pluginHome = () => process.env.BB_PLUGIN_TAKT_HOME || join(homedir(), ".bb-plugin-takt");

/** The provider (and its model) the role's chat chose (conversation-agents.json), or null for runtime.yaml's. */
function chatChoice(role: Role): { provider: string; model: string | null } | null {
  try {
    const settings = JSON.parse(readFileSync(join(pluginHome(), "conversation-agents.json"), "utf8")) as Record<string, { provider?: unknown; models?: Record<string, unknown> } | undefined>;
    const provider = settings[role]?.provider;
    if (typeof provider !== "string" || provider === "" || provider === "default") return null;
    const model = settings[role]?.models?.[provider];
    return { provider, model: typeof model === "string" && model !== "" ? model : null };
  } catch {
    return null;
  }
}

function readLayer(file: string): unknown {
  try {
    return existsSync(file) ? yaml.parse(readFileSync(file, "utf8")) : null;
  } catch {
    return null;
  }
}

/** Add what the plugin set and what can be chosen to the bridge's effort report. */
export function withRoleEfforts(overview: DirectorOverview): DirectorOverview {
  const configDirectory = overview.providers.configDirectory ?? taktConfigDirectory();
  for (const role of ["director", "manager"] as const) {
    const check = overview.providers[role];
    const effort = check.effort;
    if (!effort) continue;
    const layer = roleLayerFile(role, configDirectory);
    const own = readRoleEffort(role, readLayer(layer));
    const provider = check.chat ?? effort.runtimeProvider;
    const spec = effortSpec(provider);
    check.effort = {
      ...effort,
      owned: own.owned,
      configured: own.owned && own.provider === provider ? own.effort : null,
      provider,
      choices: spec ? [...spec.values] : [],
      layer,
    };
  }
  return overview;
}

const ROLE_LABEL = (role: Role) => (role === "director" ? tr("ディレクター", "Director") : tr("マネージャー", "Manager"));

export async function setRoleEffort(context: HostContext, role: Role, effort: string | null) {
  const configDirectory = taktConfigDirectory();
  const choice = chatChoice(role);
  let checked: { provider: string | null; effort: string | null; dropped: boolean } | null = null;
  try {
    const result = await writeRoleEffort({
      role,
      effort,
      configDirectory,
      yaml,
      choice,
      validate: async (text: string) => {
        const validation = await validateRuntimeText(text);
        return validation.ok ? null : (validation.error ?? tr("runtime.yaml の検証に失敗しました", "runtime.yaml did not validate"));
      },
      verify: async () => {
        checked = await runDirectorBridge(context, "role_check", { role }, context.signal);
      },
    });
    const now = checked as { provider: string | null; effort: string | null; dropped: boolean } | null;
    const where = result.removed ? tr(`${result.file} を削除`, `removed ${result.file}`) : result.file;
    let message =
      effort === null
        ? tr(`${ROLE_LABEL(role)}の effort を runtime.yaml の設定に戻しました（${where}）。`, `The ${ROLE_LABEL(role).toLowerCase()}'s effort is back to runtime.yaml's own setting (${where}).`)
        : tr(`${ROLE_LABEL(role)}の effort を ${effort} にしました（${where} の podium-${role}）。`, `Set the ${ROLE_LABEL(role).toLowerCase()}'s effort to ${effort} (podium-${role} in ${where}).`);
    if (role === "manager" && effort !== null) {
      message += tr(
        " TAKT にマネージャー専用の設定はないため、takt の対話モード（assistant）と、専用の設定がないときのディレクターにも同じ設定が効きます。",
        " TAKT has no manager-only setting, so the same applies to takt's conversation mode (assistant) and to the director when it has no setting of its own.",
      );
    }
    if (now && effort !== null && now.effort !== effort) {
      message += tr(` ただし TAKT が解決した effort は ${now.effort ?? "既定"} です（${now.provider ?? "?"}）。`, ` TAKT resolves the effort to ${now.effort ?? "the default"} (${now.provider ?? "?"}), though.`);
    }
    message += tr(" 開いているチャットには次のメッセージから効きます。", " Open chats pick it up from their next message.");
    return { ok: true, message, file: result.file, backup: result.backup };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error), file: roleLayerFile(role, configDirectory), backup: null };
  }
}
