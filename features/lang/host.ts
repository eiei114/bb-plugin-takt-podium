import type { HostHandlersFor } from "../../lib/contract-kit.js";
import { saveLang } from "../../lib/lang-node.js";
import type { langHostMethods } from "./contract.js";

export function langHostHandlers(): HostHandlersFor<typeof langHostMethods> {
  return {
    set_lang: async ({ lang }) => {
      saveLang(lang);
      return { lang };
    },
  };
}
