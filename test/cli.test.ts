import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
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

// --chip selects the target chip (default: uno). Mega allows pins 0-69;
// Uno keeps the 0-13 range and its exact error message.
test("parseArgs: chip defaults to uno", () => {
  assert.equal(parseArgs(["run", "x.ino"]).chip, "uno");
  assert.equal(parseArgs(["compile", "x.ino"]).chip, "uno");
});

test("parseArgs: --chip mega2560 explicit", () => {
  const args = parseArgs(["run", "x.ino", "--chip", "mega2560"]);
  assert.equal(args.command, "run");
  assert.equal(args.chip, "mega2560");
});

test("parseArgs: --chip uno explicit", () => {
  const args = parseArgs(["compile", "x.ino", "--chip", "uno"]);
  assert.equal(args.chip, "uno");
});

test("parseArgs: --chip invalid value names valid values", () => {
  assert.throws(
    () => parseArgs(["run", "x.ino", "--chip", "nano"]),
    (err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      return msg.includes("nano") && msg.includes("uno") && msg.includes("mega2560");
    },
  );
});

test("parseArgs: --pins 69 accepted with --chip mega2560", () => {
  const args = parseArgs(["run", "x.ino", "--chip", "mega2560", "--pins", "69"]);
  assert.deepEqual(args.pins, [69]);
  assert.equal(args.chip, "mega2560");
});

test("parseArgs: --pins 70 rejected with mega2560 naming 0-69", () => {
  assert.throws(
    () => parseArgs(["run", "x.ino", "--chip", "mega2560", "--pins", "70"]),
    (err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      return msg.includes("70") && msg.includes("0-69");
    },
  );
});

test("parseArgs: --pins 14 with Uno rejected with exact Uno message (byte-identical)", () => {
  assert.throws(
    () => parseArgs(["run", "x.ino", "--pins", "14"]),
    {
      message:
        'pin "14" out of range (use D0-D13 as 0-13; analog-pin tracing is not supported in v1)',
    },
  );
});

test("parseArgs: update command", () => {
  const args = parseArgs(["update"]);
  assert.equal(args.command, "update");
});

test("parseArgs: uninstall command", () => {
  const args = parseArgs(["uninstall"]);
  assert.equal(args.command, "uninstall");
});

test("parseArgs: clock defaults to 16", () => {
  assert.equal(parseArgs(["run", "x.ino"]).clockMhz, 16);
  assert.equal(parseArgs(["compile", "x.ino"]).clockMhz, 16);
});

test("parseArgs: --clock sets clockMhz", () => {
  const args = parseArgs(["run", "x.ino", "--clock", "8"]);
  assert.equal(args.clockMhz, 8);
});

test("parseArgs: --clock works for compile", () => {
  const args = parseArgs(["compile", "x.ino", "--clock", "20"]);
  assert.equal(args.command, "compile");
  assert.equal(args.clockMhz, 20);
});

test("parseArgs: rejects invalid --clock (0, -1, abc, missing)", () => {
  for (const bad of ["0", "-1", "abc"]) {
    assert.throws(
      () => parseArgs(["run", "x.ino", "--clock", bad]),
      /--clock/,
      `clock "${bad}" should be rejected`,
    );
  }
  assert.throws(
    () => parseArgs(["run", "x.ino", "--clock"]),
    /--clock requires a value/,
  );
});

test("parseArgs: --chip uno-r4 accepted", () => {
  const args = parseArgs(["run", "x.ino", "--chip", "uno-r4"]);
  assert.equal(args.command, "run");
  assert.equal(args.chip, "uno-r4");
});

test("parseArgs: --chip invalid value names uno-r4 too", () => {
  assert.throws(
    () => parseArgs(["run", "x.ino", "--chip", "nano"]),
    (err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      return msg.includes("nano") && msg.includes("uno") && msg.includes("mega2560") && msg.includes("uno-r4");
    },
  );
});

test("parseArgs: clock defaults to 48 for uno-r4, 16 for avr", () => {
  assert.equal(parseArgs(["run", "x.ino", "--chip", "uno-r4"]).clockMhz, 48);
  assert.equal(parseArgs(["compile", "x.ino", "--chip", "uno-r4"]).clockMhz, 48);
  assert.equal(parseArgs(["run", "x.ino", "--chip", "uno"]).clockMhz, 16);
  assert.equal(parseArgs(["run", "x.ino", "--chip", "mega2560"]).clockMhz, 16);
});

test("parseArgs: explicit --clock overrides chip default for uno-r4", () => {
  assert.equal(parseArgs(["run", "x.ino", "--chip", "uno-r4", "--clock", "16"]).clockMhz, 16);
  assert.equal(parseArgs(["run", "x.ino", "--clock", "16", "--chip", "uno-r4"]).clockMhz, 16);
});

test("parseArgs: --pins 13 accepted with --chip uno-r4", () => {
  const args = parseArgs(["run", "x.ino", "--chip", "uno-r4", "--pins", "13"]);
  assert.deepEqual(args.pins, [13]);
});

test("help mentions uno-r4 and functional (not cycle-accurate) note", () => {
  const r = spawnSync(process.execPath, ["dist/cli.js", "--help"], {
    encoding: "utf8",
    cwd: process.cwd(),
  });
  const out = (r.stdout ?? "") + (r.stderr ?? "");
  assert.match(out, /uno-r4/);
  assert.match(out, /Renesas RA4M1|RA4M1/);
  assert.match(out, /functional/i);
  assert.match(out, /not cycle-accurate|not cycle accurate/i);
  assert.match(out, /48\s*MHz/i);
});
