// The startup footprint banner `ardusim run` prints on stderr: the exact
// wording is pinned here, and the probe runs against real avr-size output
// (the repo's tests use the real toolchain everywhere else — no mocks).
import { test } from "node:test";
import assert from "node:assert/strict";
import { compileSketch } from "../dist/compile.js";
import { measureUsage, formatUsage } from "../dist/usage.js";
import { FLASH_BYTES, SRAM_BYTES } from "../dist/chip.js";

test("formats the startup usage line", () => {
  assert.equal(
    formatUsage({ flashUsed: 21228, ramUsed: 266 }),
    "flash: 21228/32768 bytes (65%), ram: 266/2048 bytes (13%)"
  );
  assert.equal(
    formatUsage({ flashUsed: 0, ramUsed: 0 }),
    "flash: 0/32768 bytes (0%), ram: 0/2048 bytes (0%)"
  );
});

test("measures real compiled sketches", () => {
  const blink = compileSketch("examples/blink.ino");
  const usage = measureUsage(blink.elfPath);
  assert.ok(usage.flashUsed > 0, "flash used should be positive");
  assert.ok(usage.flashUsed < FLASH_BYTES, "flash used should fit the chip");
  assert.ok(usage.ramUsed >= 0, "ram used cannot be negative");
  assert.ok(usage.ramUsed < SRAM_BYTES, "ram used should fit the chip");

  // The bigger sketch must report more flash than the smaller one —
  // the probe distinguishes sketches, not just "some number".
  const remember = compileSketch("examples/eeprom-remember.ino");
  assert.ok(
    measureUsage(remember.elfPath).flashUsed > usage.flashUsed,
    "eeprom-remember (bigger sketch) should use more flash than blink"
  );
});

// The CLI's best-effort banner depends on this contract: a path avr-size
// cannot read must throw (surfacing as the one-line warning), never
// silently report zeros.
test("measureUsage throws on a file avr-size cannot read", () => {
  assert.throws(() => measureUsage("examples/blink.ino"), (err: unknown) => {
    assert.ok(err instanceof Error);
    return err.message.length > 0;
  });
});