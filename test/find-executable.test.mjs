import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { taktDependencyFile } from "../lib/find-executable.mjs";

function file(path) {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, "");
  return path;
}

test("a TAKT dependency is found inside the package (npm layout)", () => {
  const root = join(realpathSync(mkdtempSync(join(tmpdir(), "takt-npm-"))), "node_modules", "takt");
  file(join(root, "package.json"));
  const sdk = file(join(root, "node_modules", "@agentclientprotocol", "sdk", "dist", "acp.js"));
  assert.equal(taktDependencyFile(root, "@agentclientprotocol/sdk", "dist/acp.js"), sdk);
});

test("a TAKT dependency is found next to the package (aube / mise layout)", () => {
  const store = join(realpathSync(mkdtempSync(join(tmpdir(), "takt-aube-"))), "node_modules", ".mise", "takt@0.81.0", "node_modules");
  const root = join(store, "takt");
  file(join(root, "package.json"));
  const sdk = file(join(store, "@agentclientprotocol", "sdk", "dist", "acp.js"));
  assert.equal(taktDependencyFile(root, "@agentclientprotocol/sdk", "dist/acp.js"), sdk);
});

test("a missing dependency points at the npm location", () => {
  const root = join(realpathSync(mkdtempSync(join(tmpdir(), "takt-none-"))), "takt");
  file(join(root, "package.json"));
  assert.equal(taktDependencyFile(root, "@agentclientprotocol/sdk", "dist/acp.js"), join(root, "node_modules", "@agentclientprotocol", "sdk", "dist", "acp.js"));
});
