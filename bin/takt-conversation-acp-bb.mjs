#!/usr/bin/env node
// Entry for TAKT's director / manager conversations as bb chat agents.
// Installed as two commands (symlinks to the small wrappers next to this file):
//   takt-director-acp-bb   → mode "director"
//   takt-manager-acp-bb    → mode "manager" (the thread's checkout is the repository)
// `--self-check` prints JSON {ok, mode, taktRoot, taktVersion, errors}.
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { Writable } from "node:stream";

// stdout carries protocol messages only; anything else TAKT prints goes to stderr.
const writeToStdout = process.stdout.write.bind(process.stdout);
const protocolOutput = new Writable({
  write(chunk, encoding, callback) {
    writeToStdout(chunk, encoding, callback);
  },
});
process.stdout.write = process.stderr.write.bind(process.stderr);

const traceFile = process.env.TAKT_ACP_BB_TRACE;
function trace(line) {
  if (!traceFile) return;
  try {
    appendFileSync(traceFile, `${line}\n`);
  } catch {
    // Tracing is best effort.
  }
}

function findTaktRoot() {
  if (process.env.TAKT_ROOT) return realpathSync(process.env.TAKT_ROOT);
  const entry = execFileSync("/bin/sh", ["-c", "command -v takt"], { encoding: "utf8" }).trim();
  let dir = dirname(realpathSync(entry));
  while (dir !== dirname(dir)) {
    if (existsSync(join(dir, "package.json")) && existsSync(join(dir, "dist", "features", "manager", "conversationIpcClient.js"))) return dir;
    dir = dirname(dir);
  }
  throw new Error(`cannot find the TAKT package from ${entry}`);
}

export async function run(mode) {
  if (process.argv.includes("--self-check")) {
    let result = { ok: false, mode, taktRoot: null, taktVersion: null, errors: [] };
    try {
      const { selfCheck } = await import("./takt-conversation-acp-bb-agent.mjs");
      result = await selfCheck({ taktRoot: findTaktRoot(), mode });
    } catch (error) {
      result.errors.push(error instanceof Error ? error.message : String(error));
    }
    writeToStdout(`${JSON.stringify(result)}\n`, () => process.exit(result.ok ? 0 : 1));
    return;
  }
  try {
    const { startConversationAgent } = await import("./takt-conversation-acp-bb-agent.mjs");
    await startConversationAgent({ mode, taktRoot: findTaktRoot(), protocolOutput, trace });
  } catch (error) {
    process.stderr.write(`takt-${mode}-acp-bb: ${error instanceof Error ? error.stack : String(error)}\n`);
    process.exit(1);
  }
}
