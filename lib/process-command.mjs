// The command line of a running process, on every platform.
//
// The host reads it to tell which program holds a pid (the TAKT daemon, a
// `takt run`, a `takt watch`) before trusting a pid file. macOS and Linux have
// `ps -o command= -p <pid>`; Windows has no `ps`, so there the command line
// comes from Win32_Process through PowerShell.
//
// PowerShell takes a second or more to start, and the pages poll, so on Windows
// a pid's command line is remembered for a minute: a live process keeps its
// command line, and callers check that the pid is alive before asking.
//
// This file is imported by the host (TypeScript, bundled by bb) and by the
// tests, so it stays dependency-free ESM with JSDoc types.
import { execFile } from "node:child_process";

const WINDOWS = process.platform === "win32";
const CACHE_MS = 60_000;

/** @type {Map<number, { command: string | null, at: number }>} */
const cache = new Map();

/**
 * Run a command and resolve with its trimmed stdout, or "" when it fails.
 *
 * @param {string} file
 * @param {string[]} args
 * @param {{ env?: NodeJS.ProcessEnv, timeout: number }} options
 * @returns {Promise<string>}
 */
function output(file, args, options) {
  return new Promise((resolve) => {
    execFile(file, args, { env: options.env, timeout: options.timeout, windowsHide: true }, (error, stdout) => {
      resolve(error ? "" : String(stdout).trim());
    });
  });
}

/**
 * The PowerShell arguments that print one process's command line.
 * The pid is an integer, so it goes into the filter as is.
 *
 * @param {number} pid
 */
export function windowsCommandLineArgs(pid) {
  return ["-NoProfile", "-NonInteractive", "-Command", `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CommandLine`];
}

/**
 * The command line of process `pid`, or null when it is gone or cannot be read.
 *
 * @param {number} pid
 * @param {{ env?: NodeJS.ProcessEnv, now?: number }} [options]
 * @returns {Promise<string | null>}
 */
export async function processCommandLine(pid, options = {}) {
  if (!Number.isInteger(pid) || pid <= 0) return null;
  if (!WINDOWS) {
    const command = await output("ps", ["-o", "command=", "-p", String(pid)], { env: options.env, timeout: 5_000 });
    return command === "" ? null : command;
  }
  const now = options.now ?? Date.now();
  const cached = cache.get(pid);
  if (cached && now - cached.at < CACHE_MS) return cached.command;
  const text = await output("powershell.exe", windowsCommandLineArgs(pid), { env: options.env, timeout: 15_000 });
  const command = text === "" ? null : text;
  // A failed read is not remembered: the next poll tries again.
  if (command !== null) cache.set(pid, { command, at: now });
  for (const [key, entry] of cache) if (now - entry.at >= CACHE_MS) cache.delete(key);
  return command;
}

/**
 * A command line with Windows path separators turned into "/", so the same
 * substring checks ("/app/daemon", "/takt/dist/") work on every platform.
 *
 * @param {string} command
 */
export function slashed(command) {
  return command.replace(/\\/g, "/");
}
