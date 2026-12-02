// 表示言語 / display language: the page tells the server, and the server each
// host, which language to make messages in.
import { z } from "zod";
import { LANGS } from "../../lib/lang.js";

const langInput = z.object({ lang: z.enum(LANGS) });
const langOutput = z.object({ lang: z.enum(LANGS) });

export const langHostMethods = {
  set_lang: { input: langInput.strict(), output: langOutput },
};

export const langRpcMethods = {
  set_lang: { input: langInput, output: langOutput },
};
