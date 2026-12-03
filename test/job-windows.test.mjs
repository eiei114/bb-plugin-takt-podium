// The Windows job launcher and process-tree stop, without bb or a real job:
// run like the host runs them, against commands that are here.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { findTaktPackage } from "../lib/find-executable.mjs";
import { LAUNCHER_FILE, LAUNCHER_SOURCE, SPEC_FILE, startLauncher, stopTree, taktEntry } from "../lib/job-windows.mjs";

const MARKER = "[test-takt] exit ";

function jobDir() {
  return mkdtempSync(join(tmpdir(), "takt-podium-job-"));
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** The installed TAKT's package directory, or null on a machine without TAKT. */
function taktRoot() {
  return findTaktPackage("bin/takt", { command: "takt" });
}

async function waitForExit(pid, ms = 30_000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (!alive(pid)) return true;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return !alive(pid);
}

test("the launcher runs the steps in order, stops at the first failure and writes the exit marker", () => {
  const dir = jobDir();
  writeFileSync(join(dir, LAUNCHER_FILE), LAUNCHER_SOURCE);
  writeFileSync(
    join(dir, SPEC_FILE),
    JSON.stringify({
      cwd: dir,
      marker: MARKER,
      steps: [
        { echo: "== one", file: process.execPath, args: ["-e", "console.log('first step ran')"] },
        { echo: "== two", file: process.execPath, args: ["-e", "console.log('second step ran'); process.exitCode = 3"] },
        { echo: "== three", file: process.execPath, args: ["-e", "console.log('third step must not run')"] },
      ],
    }),
  );

  const run = spawnSync(process.execPath, [join(dir, LAUNCHER_FILE)], { encoding: "utf8", windowsHide: true });
  const output = `${run.stdout}\n${run.stderr}`;
  assert.equal(run.status, 3, output);
  assert.match(output, /== one/);
  assert.match(output, /first step ran/);
  assert.match(output, /== two/);
  assert.match(output, /second step ran/);
  assert.doesNotMatch(output, /== three/);
  const last = run.stdout.trimEnd().split(/\r?\n/).at(-1);
  assert.equal(last, `${MARKER}3`);
});

test("a step that cannot start is reported in the log and ends the job", () => {
  const dir = jobDir();
  writeFileSync(join(dir, LAUNCHER_FILE), LAUNCHER_SOURCE);
  writeFileSync(
    join(dir, SPEC_FILE),
    JSON.stringify({ cwd: dir, marker: MARKER, steps: [{ echo: "== missing", file: join(dir, "no-such-takt.cmd"), args: [] }] }),
  );

  const run = spawnSync(process.execPath, [join(dir, LAUNCHER_FILE)], { encoding: "utf8", windowsHide: true });
  assert.equal(run.status, 127);
  assert.match(run.stderr, /could not start/);
  assert.ok(run.stdout.includes(`${MARKER}127`), run.stdout);
});

test("stopTree ends the launcher and the node processes it started", async () => {
  const tree = spawn(
    process.execPath,
    [
      "-e",
      [
        "const { spawn } = require('node:child_process');",
        "const grandchild = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 120000)'], { stdio: 'ignore' });",
        "console.log(grandchild.pid);",
        "setTimeout(() => {}, 120000);",
      ].join("\n"),
    ],
    { detached: true, stdio: ["ignore", "pipe", "ignore"] },
  );
  let printed = "";
  let timer;
  try {
    const grandchild = await new Promise((resolve, reject) => {
      tree.stdout.on("data", (chunk) => {
        printed += chunk.toString("utf8");
        const pid = Number(printed.trim().split(/\s+/)[0]);
        if (Number.isInteger(pid) && pid > 0) resolve(pid);
      });
      tree.on("error", reject);
      timer = setTimeout(() => reject(new Error(`no grandchild pid (stdout: ${printed})`)), 10_000);
    });
    clearTimeout(timer);
    tree.unref();
    assert.ok(alive(tree.pid), "the tree is running before the stop");
    assert.ok(alive(grandchild), "the grandchild is running before the stop");

    assert.equal(stopTree(tree.pid), true);
    assert.equal(alive(tree.pid), false, "the launcher is gone");
    assert.equal(alive(grandchild), false, "no node process is left behind");
  } finally {
    clearTimeout(timer);
    try {
      stopTree(tree.pid, { killMs: 1_000 });
    } catch {
      // already gone
    }
  }
});

test("taktEntry is the file the npm shim would run, and this Node can run it", (t) => {
  const root = taktRoot();
  if (!root) {
    t.skip("takt is not installed here");
    return;
  }
  const entry = taktEntry(root);
  assert.match(entry, /[\\/]bin[\\/]takt$/);
  const run = spawnSync(process.execPath, [entry, "--version"], { encoding: "utf8", windowsHide: true });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout.trim(), /^\d+\.\d+\.\d+/);
});

test("taktEntry falls back to the CLI bundle when a package has no bin/takt", () => {
  const root = jobDir();
  mkdirSync(join(root, "dist", "app", "cli"), { recursive: true });
  writeFileSync(join(root, "dist", "app", "cli", "index.js"), "console.log('cli bundle')");
  assert.equal(taktEntry(root), join(root, "dist", "app", "cli", "index.js"));
});

test("a real takt job started like the host does writes its log and its exit code", async (t) => {
  const root = taktRoot();
  if (!root) {
    t.skip("takt is not installed here");
    return;
  }
  const cwd = jobDir();
  const logFile = join(cwd, "job.log");
  const pid = startLauncher(cwd, logFile, {
    cwd,
    marker: MARKER,
    steps: [{ file: process.execPath, args: [taktEntry(root), "run"] }],
  });
  assert.ok(Number.isInteger(pid), "the launcher started");

  assert.equal(await waitForExit(pid), true, "the job ends on its own");
  const log = readFileSync(logFile, "utf8");
  assert.match(log, /No pending tasks|TAKT/);
  assert.ok(log.trimEnd().split(/\r?\n/).at(-1) === `${MARKER}0`, log);
});

test("a failing takt command records its exit code in the log", async (t) => {
  const root = taktRoot();
  if (!root) {
    t.skip("takt is not installed here");
    return;
  }
  const cwd = jobDir();
  const logFile = join(cwd, "job.log");
  const pid = startLauncher(cwd, logFile, {
    cwd,
    marker: MARKER,
    steps: [{ echo: "== takt install not-a-provider", file: process.execPath, args: [taktEntry(root), "install", "not-a-provider"] }],
  });
  assert.ok(Number.isInteger(pid), "the launcher started");

  assert.equal(await waitForExit(pid), true, "the job ends on its own");
  const log = readFileSync(logFile, "utf8");
  assert.match(log, /== takt install not-a-provider/);
  const marker = log.trimEnd().split(/\r?\n/).at(-1);
  assert.match(marker, /^\[test-takt\] exit [1-9]/);
});
