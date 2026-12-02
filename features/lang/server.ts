import type { RpcHandlersFor } from "../../lib/contract-kit.js";
import { isLang, lang as currentLang, setLang } from "../../lib/lang.js";
import type { ServerApi } from "../../lib/server-api.js";
import type { langRpcMethods } from "./contract.js";

const LANG_KEY = "ui:lang";

/** Use the language the page chose last (until it tells again). */
export async function langSetup(api: ServerApi): Promise<void> {
  const saved = await api.bb.storage.kv.get<string>(LANG_KEY).catch(() => null);
  if (isLang(saved)) setLang(saved);
}

export function langRpcHandlers(api: ServerApi): RpcHandlersFor<typeof langRpcMethods> {
  const { bb, host, listProjects } = api;
  return {
    set_lang: async ({ lang }) => {
      const changed = lang !== currentLang();
      setLang(lang);
      if (changed || (await bb.storage.kv.get<string>(LANG_KEY)) !== lang) await bb.storage.kv.set(LANG_KEY, lang);
      // Every machine with a project: its host makes messages (and its chat agents read lang.json).
      const hostIds = [...new Set((await listProjects().catch(() => [])).map((project) => project.hostId))];
      await Promise.all(hostIds.map((hostId) => host.call("set_lang", { lang }, { hostId }).catch(() => undefined)));
      if (changed) api.invalidate("action");
      return { lang };
    },
  };
}
