import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { compileSketch } from "../dist/compile.js";

function hasArmToolchain(): boolean {
  const r = spawnSync("arm-none-eabi-g++", ["--version"], { encoding: "utf8" });
  return r.status === 0;
}

const skip = !hasArmToolchain()
  ? "arm-none-eabi-g++ not available on PATH (install ARM GNU toolchain to run)"
  : false;

test("compiles blink for uno-r4 (Renesas RA4M1) to an ELF", { skip }, () => {
  const result = compileSketch("examples/blink.ino", "uno-r4");
  assert.ok(existsSync(result.elfPath), `elf missing at ${result.elfPath}`);
  // QEMU arduino-uno-r4 loads the ELF (-kernel). HEX is optional but nice.
  if (existsSync(result.hexPath)) {
    const hex = readFileSync(result.hexPath, "utf8");
    assert.ok(hex.startsWith(":"), "hex should be Intel HEX");
  }
});

test("uno-r4 build is cached and cache key is separate from AVR", { skip }, () => {
  const first = compileSketch("examples/blink.ino", "uno-r4");
  const second = compileSketch("examples/blink.ino", "uno-r4");
  assert.equal(first.hexPath, second.hexPath, "same content+target → same cache dir");
  assert.equal(first.elfPath, second.elfPath);

  const avr = compileSketch("examples/blink.ino", "uno");
  assert.notEqual(first.buildDir, avr.buildDir, "renesas vs avr must not share cache dir");
});
