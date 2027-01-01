import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, symlinkSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const INSTALL = join(process.cwd(), "install.sh");

function run(args: string[], env: Record<string, string> = {}) {
  return spawnSync("bash", [INSTALL, ...args], {
    encoding: "utf8",
    env: { ...process.env, ...env },
  });
}

test("install.sh --help prints usage and exits 0", () => {
  const r = run(["--help"]);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /install|update|uninstall/);
});

test("install.sh uninstall is idempotent and removes install dir + symlink", () => {
  const root = mkdtempSync(join(tmpdir(), "ardusim-inst-"));
  const home = join(root, "home", ".ardusim");
  const bin = join(root, "bin");
  mkdirSync(join(home, "dist"), { recursive: true });
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(home, "dist", "cli.js"), "#!/usr/bin/env node\n");
  writeFileSync(join(home, ".install.json"), JSON.stringify({ home, binDir: bin, ref: "r", repo: "x" }));
  symlinkSync(join(home, "dist", "cli.js"), join(bin, "ardusim"));

  const r = run(["uninstall"], { ARDUSIM_HOME: home, ARDUSIM_BIN_DIR: bin });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.equal(existsSync(home), false);
  assert.equal(existsSync(join(bin, "ardusim")), false);

  // second run is a no-op success
  const r2 = run(["uninstall"], { ARDUSIM_HOME: home, ARDUSIM_BIN_DIR: bin });
  assert.equal(r2.status, 0, r2.stderr + r2.stdout);
});

test("install.sh rejects unknown action", () => {
  const r = run(["bogus"]);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr + r.stdout, /unknown action|usage/i);
});

test("install.sh uninstall leaves unrelated ardusim bin file in place", () => {
  const root = mkdtempSync(join(tmpdir(), "ardusim-inst-"));
  const home = join(root, "home", ".ardusim");
  const bin = join(root, "bin");
  mkdirSync(home, { recursive: true });
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(home, ".install.json"), JSON.stringify({ home, binDir: bin, ref: "r", repo: "x" }));
  // Unrelated file (not a symlink into this install)
  writeFileSync(join(bin, "ardusim"), "#!/bin/sh\necho other\n");

  const r = run(["uninstall"], { ARDUSIM_HOME: home, ARDUSIM_BIN_DIR: bin });
  assert.equal(r.status, 0, r.stderr + r.stdout);
  assert.equal(existsSync(home), false);
  assert.equal(existsSync(join(bin, "ardusim")), true, "unrelated bin should be preserved");
});
