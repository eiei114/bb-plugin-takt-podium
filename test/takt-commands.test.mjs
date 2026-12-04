// Starting TAKT's commands and reading process command lines the way the host
// does, without bb: on Windows `takt` / `takt-mcp` are .cmd shims that Node
// cannot spawn, so the host runs their JavaScript entries with this Node.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { findTaktPackage } from "../lib/find-executable.mjs";
import { npmEntry, taktBinEntry, taktEntry } from "../lib/job-windows.mjs";
import { processCommandLine, slashed, windowsCommandLineArgs } from "../lib/process-command.mjs";

function tempDir() {
  return mkdtempSync(join(tmpdir(), "takt-podium-cmd-"));
}

/** The installed TAKT's package directory, or null on a machine without TAKT. */
function taktRoot() {
  return findTaktPackage("dist", { command: "takt" });
}

/** A fake TAKT package with the given bin map and files. */
function fakePackage(bin, files) {
  const root = tempDir();
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "takt", version: "0.0.0", bin }));
  for (const file of files) {
    mkdirSync(join(root, file, ".."), { recursive: true });
    writeFileSync(join(root, file), "");
  }
  return root;
}

test("taktBinEntry reads a command's entry from the package's bin map", () => {
  const root = fakePackage({ takt: "./bin/takt", "takt-mcp": "./dist/app/mcp/index.js" }, ["bin/takt", "dist/app/mcp/index.js"]);
  assert.equal(taktBinEntry(root, "takt-mcp"), join(root, "dist", "app", "mcp", "index.js"));
  assert.equal(taktBinEntry(root, "takt"), taktEntry(root));
});

test("taktBinEntry is null for a command the package does not ship, or whose file is missing", () => {
  const root = fakePackage({ takt: "./bin/takt", "takt-mcp": "./dist/app/mcp/index.js" }, ["bin/takt"]);
  assert.equal(taktBinEntry(root, "takt-mcp"), null, "listed, but the file is not there");
  assert.equal(taktBinEntry(root, "takt-acp"), null, "not in the bin map");
  assert.equal(taktBinEntry(tempDir(), "takt-mcp"), null, "no package.json");
});

test("a real takt-mcp started like the host does answers initialize and lists tasks", async (t) => {
  const root = taktRoot();
  const entry = root ? taktBinEntry(root, "takt-mcp") : null;
  if (!entry) {
    t.skip("takt (with takt-mcp) is not installed here");
    return;
  }
  const cwd = tempDir();
  const child = spawn(process.execPath, [entry, "--tool-set", "all"], { cwd, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  const waiters = new Map();
  let buffer = "";
  let stderr = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => {
    stderr = (stderr + chunk).slice(-2000);
  });
  child.stdout.on("data", (chunk) => {
    buffer += chunk;
    let newline;
    while ((newline = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (line === "") continue;
      try {
        const message = JSON.parse(line);
        waiters.get(message.id)?.(message);
      } catch {
        // Not a JSON-RPC line.
      }
    }
  });
  let nextId = 1;
  const request = (method, params) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      const timer = setTimeout(() => reject(new Error(`${method} timed out; stderr: ${stderr}`)), 60_000);
      waiters.set(id, (message) => {
        clearTimeout(timer);
        resolve(message);
      });
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  try {
    const init = await request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "takt-podium-test", version: "0" } });
    assert.ok(init.result, `initialize failed: ${JSON.stringify(init.error)}`);
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
    const listed = await request("tools/call", { name: "takt_list_tasks", arguments: { limit: 5, cwd } });
    assert.notEqual(listed.result?.isError, true, JSON.stringify(listed));
    const text = (listed.result?.content ?? []).map((block) => block.text ?? "").join("");
    assert.ok(Array.isArray(JSON.parse(text).tasks), text);
  } finally {
    child.kill();
  }
});

test("npmEntry uses the prefix's own npm, else the npm that ships with this Node", () => {
  const withNpm = tempDir();
  mkdirSync(join(withNpm, "node_modules", "npm", "bin"), { recursive: true });
  writeFileSync(join(withNpm, "node_modules", "npm", "bin", "npm-cli.js"), "");
  assert.equal(npmEntry(withNpm), join(withNpm, "node_modules", "npm", "bin", "npm-cli.js"));

  const nodeDir = tempDir();
  mkdirSync(join(nodeDir, "node_modules", "npm", "bin"), { recursive: true });
  writeFileSync(join(nodeDir, "node_modules", "npm", "bin", "npm-cli.js"), "");
  const bare = tempDir();
  assert.equal(npmEntry(bare, join(nodeDir, "node.exe")), join(nodeDir, "node_modules", "npm", "bin", "npm-cli.js"));
  assert.equal(npmEntry(bare, join(tempDir(), "node.exe")), join(bare, "node_modules", "npm", "bin", "npm-cli.js"), "no npm anywhere: the prefix's path, which fails loudly");
});

test("processCommandLine reads a running process's command line", async () => {
  const marker = `takt-podium-marker-${process.pid}`;
  const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)", marker], { stdio: "ignore", windowsHide: true });
  try {
    await new Promise((resolve) => setTimeout(resolve, 300));
    const command = await processCommandLine(child.pid);
    assert.ok(command !== null && command.includes(marker), `command line: ${command}`);
  } finally {
    child.kill();
  }
});

test("processCommandLine is null for a pid that is not a running process", async () => {
  assert.equal(await processCommandLine(0), null);
  assert.equal(await processCommandLine(-1), null);
  assert.equal(await processCommandLine(1.5), null);
  const child = spawn(process.execPath, ["-e", ""], { stdio: "ignore", windowsHide: true });
  await new Promise((resolve) => child.on("exit", resolve));
  assert.equal(await processCommandLine(child.pid), null);
});

test("the Windows command line query keeps the pid as a number in the filter", () => {
  assert.deepEqual(windowsCommandLineArgs(1234).slice(0, 3), ["-NoProfile", "-NonInteractive", "-Command"]);
  assert.match(windowsCommandLineArgs(1234)[3], /ProcessId=1234"/);
});

test("slashed lets the same path checks match Windows command lines", () => {
  assert.equal(slashed("C:\\Users\\me\\AppData\\Roaming\\npm\\node_modules\\takt\\dist\\app\\daemon\\index.js"), "C:/Users/me/AppData/Roaming/npm/node_modules/takt/dist/app/daemon/index.js");
  assert.ok(slashed("node C:\\x\\takt\\dist\\app\\daemon\\worker-pool.js").includes("/app/daemon"));
});
