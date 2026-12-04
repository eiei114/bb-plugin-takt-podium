// The Windows form of a detached job: a launcher plus a process-tree stop.
//
// POSIX jobs run through /bin/sh (`{ <script> } < /dev/null; echo "exit $?"`),
// which Windows does not have, and Node cannot spawn a `takt.cmd` shim without
// a shell. So on Windows the host writes this launcher into the job directory
// next to `job-command.json` and starts it with the same log descriptors:
//
//   job-launcher.mjs   this file's LAUNCHER_SOURCE (no shell, no quoting)
//   job-command.json   { cwd, marker, steps: [{ echo?, file, args }] }
//
// The launcher runs the steps in order until one fails, prints the same exit
// marker the POSIX shell prints, and exits with the same code. Its output is the
// job log, so live progress, the recorded exit code and the stop behaviour stay
// what the readers (jobStatus, the Tasks tab, Settings) already expect.
//
// This file is imported by the host (TypeScript, bundled by bb) and by the
// tests, so it stays dependency-free ESM with JSDoc types.
import { spawn, spawnSync } from "node:child_process";
import { closeSync, existsSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/** The launcher written into every Windows job directory. */
export const LAUNCHER_SOURCE = `// Detached job launcher for Windows, written by TAKT Podium into the job directory.
// It runs job-command.json without a shell and prints the exit marker the
// plugin reads from the log. Do not edit: it is rewritten on every start.
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
let spec;
try {
  spec = JSON.parse(readFileSync(join(here, "job-command.json"), "utf8"));
} catch (error) {
  process.stderr.write("[bb-plugin-takt] could not read job-command.json: " + (error && error.message ? error.message : String(error)) + "\\n");
  process.exit(1);
}

function run(step) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(step.file, step.args, {
        cwd: spec.cwd,
        env: process.env,
        stdio: ["ignore", "inherit", "inherit"],
        windowsHide: true,
      });
    } catch (error) {
      process.stderr.write("[bb-plugin-takt] could not start " + step.file + ": " + (error && error.message ? error.message : String(error)) + "\\n");
      resolve(127);
      return;
    }
    child.on("error", (error) => {
      process.stderr.write("[bb-plugin-takt] could not start " + step.file + ": " + (error && error.message ? error.message : String(error)) + "\\n");
      resolve(127);
    });
    // A grandchild may hold the console; the step is done when its own pid ends.
    child.on("close", (code) => resolve(code === null ? 1 : code));
  });
}

let code = 0;
for (const step of spec.steps) {
  if (step.echo) process.stdout.write(step.echo + "\\n");
  code = await run(step);
  if (code !== 0) break;
}
process.stdout.write("\\n" + spec.marker + code + "\\n");
process.exit(code);
`;

/** The file the launcher reads its steps from, inside the job directory. */
export const SPEC_FILE = "job-command.json";

/** The launcher file name inside the job directory. */
export const LAUNCHER_FILE = "job-launcher.mjs";

/**
 * Write the launcher and `spec` into `jobDirectory`, then start the launcher
 * detached with the job log on both output descriptors, the way the POSIX job
 * starts its shell.
 *
 * @param {string} jobDirectory
 * @param {string} logFile
 * @param {{ cwd: string, marker: string, steps: Array<{ echo?: string, file: string, args: string[] }> }} spec
 * @param {{ env?: NodeJS.ProcessEnv }} [options]
 * @returns {number | undefined} the recorded pid (the launcher's)
 */
export function startLauncher(jobDirectory, logFile, spec, options = {}) {
  writeFileSync(join(jobDirectory, LAUNCHER_FILE), LAUNCHER_SOURCE);
  writeFileSync(join(jobDirectory, SPEC_FILE), `${JSON.stringify(spec, null, 2)}\n`);
  const fd = openSync(logFile, "a");
  try {
    const child = spawn(process.execPath, [join(jobDirectory, LAUNCHER_FILE)], {
      cwd: spec.cwd,
      env: options.env ?? process.env,
      detached: true,
      stdio: ["ignore", fd, fd],
      windowsHide: true,
    });
    child.unref();
    return child.pid;
  } finally {
    closeSync(fd);
  }
}

/**
 * The TAKT CLI entry as a Node script, so Windows runs no shell and no .cmd.
 *
 * npm's global `takt` is a .cmd shim on Windows (Node refuses to spawn it
 * without a shell) that forwards to the package's bin/takt; running that file
 * with this Node is the same program without the shell.
 *
 * @param {string} root the TAKT package directory
 */
export function taktEntry(root) {
  const wrapped = join(root, "bin", "takt");
  return existsSync(wrapped) ? wrapped : join(root, "dist", "app", "cli", "index.js");
}

/**
 * The JavaScript entry of one of TAKT's commands, from the package's `bin` map
 * (`takt` → bin/takt, `takt-mcp` → dist/app/mcp/index.js), or null when the
 * package does not ship that command.
 *
 * On Windows these commands are .cmd shims that Node cannot spawn without a
 * shell; running the entry with this Node is the same program.
 *
 * @param {string} root the TAKT package directory
 * @param {string} name the command name, such as "takt" or "takt-mcp"
 * @returns {string | null}
 */
export function taktBinEntry(root, name) {
  if (name === "takt") return taktEntry(root);
  try {
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    const relative = typeof pkg.bin === "string" ? (pkg.name === name ? pkg.bin : null) : pkg.bin?.[name];
    if (typeof relative !== "string") return null;
    const entry = join(root, relative);
    return existsSync(entry) ? entry : null;
  } catch {
    return null;
  }
}

/**
 * npm's JavaScript entry for an npm prefix, for the update job: npm's own bin
 * shim is a shell script on Windows too. A global prefix holds npm only when
 * npm was installed into it; otherwise the npm that ships with this Node runs
 * the install (with `--prefix`, so the target is the same).
 *
 * @param {string} prefix the npm global prefix
 * @param {string} [execPath] the Node whose bundled npm is the fallback
 */
export function npmEntry(prefix, execPath = process.execPath) {
  const own = join(prefix, "node_modules", "npm", "bin", "npm-cli.js");
  if (existsSync(own)) return own;
  const bundled = join(dirname(execPath), "node_modules", "npm", "bin", "npm-cli.js");
  return existsSync(bundled) ? bundled : own;
}

/** Block the current thread, for the bounded waits below. */
function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function defaultAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function waitForExit(pid, alive, ms) {
  const deadline = Date.now() + ms;
  for (;;) {
    if (!alive(pid)) return true;
    if (Date.now() >= deadline) return !alive(pid);
    sleepSync(50);
  }
}

/**
 * Stop a Windows job's whole process tree: its launcher and everything the
 * launcher started (takt and the tasks takt runs).
 *
 * `taskkill /T` without `/F` only ends processes that have a window: for a
 * console job it fails with exit 128 and stops nothing, so the polite pass is
 * followed by `/F` as soon as it leaves the tree running. There is no SIGINT on
 * Windows, so a stopped job does not get to finish its own cleanup.
 *
 * @param {number} pid the recorded job pid
 * @param {{ alive?: (pid: number) => boolean, graceMs?: number, killMs?: number }} [options]
 * @returns {boolean} whether the recorded pid is gone
 */
export function stopTree(pid, options = {}) {
  const { alive = defaultAlive, graceMs = 300, killMs = 5_000 } = options;
  const taskkill = (force) => {
    try {
      spawnSync("taskkill", ["/PID", String(pid), "/T", ...(force ? ["/F"] : [])], { windowsHide: true, stdio: "ignore" });
    } catch {
      // taskkill is part of Windows; a failure here just means nothing was stopped.
    }
  };
  taskkill(false);
  if (waitForExit(pid, alive, graceMs)) return true;
  taskkill(true);
  return waitForExit(pid, alive, killMs);
}
