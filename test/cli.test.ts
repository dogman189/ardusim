import { test } from "node:test";
import assert from "node:assert/strict";
import { parseArgs } from "../dist/cli.js";

// parseArgs is the CLI's pure argument parser: no side effects, throws on
// invalid input with clear messages (the CLI prefixes "error: " and exits 1).

test("parseArgs: run with all options", () => {
  const args = parseArgs([
    "run",
    "examples/blink.ino",
    "--duration",
    "3",
    "--pins",
    "13,12",
    "--realtime",
  ]);
  assert.equal(args.command, "run");
  assert.equal(args.sketch, "examples/blink.ino");
  assert.equal(args.durationSec, 3);
  assert.deepEqual(args.pins, [13, 12]);
  assert.equal(args.realtime, true);
});

test("parseArgs: run minimal", () => {
  const args = parseArgs(["run", "examples/blink.ino"]);
  assert.equal(args.command, "run");
  assert.equal(args.sketch, "examples/blink.ino");
  assert.equal(args.durationSec, undefined);
  assert.equal(args.pins, undefined);
  assert.equal(args.realtime, false);
});

test("parseArgs: compile", () => {
  const args = parseArgs(["compile", "examples/blink.ino"]);
  assert.equal(args.command, "compile");
  assert.equal(args.sketch, "examples/blink.ino");
  assert.equal(args.realtime, false);
});

test("parseArgs: help — no args, --help, -h", () => {
  assert.equal(parseArgs([]).command, "help");
  assert.equal(parseArgs(["--help"]).command, "help");
  assert.equal(parseArgs(["-h"]).command, "help");
});

test("parseArgs: rejects out-of-range pins (99, A0, abc)", () => {
  for (const bad of ["99", "A0", "abc"]) {
    assert.throws(
      () => parseArgs(["run", "x.ino", "--pins", bad]),
      /out of range/,
      `pin "${bad}" should be rejected`,
    );
  }
});

test("parseArgs: rejects invalid duration (abc, 0, -2)", () => {
  for (const bad of ["abc", "0", "-2"]) {
    assert.throws(
      () => parseArgs(["run", "x.ino", "--duration", bad]),
      /--duration/,
      `duration "${bad}" should be rejected`,
    );
  }
});

test("parseArgs: rejects unknown flag", () => {
  assert.throws(() => parseArgs(["run", "x.ino", "--bogus"]), /unknown flag/);
});

test("parseArgs: rejects missing sketch", () => {
  assert.throws(() => parseArgs(["run"]), /missing sketch/);
  assert.throws(() => parseArgs(["compile"]), /missing sketch/);
});

// --fresh-eeprom is a boolean flag (like --realtime): no value, anywhere in
// the argument list.
test("parseArgs: run with --fresh-eeprom", () => {
  const args = parseArgs([
    "run",
    "examples/blink.ino",
    "--duration",
    "3",
    "--fresh-eeprom",
  ]);
  assert.equal(args.command, "run");
  assert.equal(args.freshEeprom, true);
  assert.equal(args.durationSec, 3);
});

test("parseArgs: freshEeprom defaults to false", () => {
  const args = parseArgs(["run", "examples/blink.ino"]);
  assert.equal(args.freshEeprom, false);
});
