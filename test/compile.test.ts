import { test } from "node:test";
import assert from "node:assert/strict";
import {
  existsSync,
  readFileSync,
  mkdtempSync,
  writeFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compileSketch, CHIP_TARGETS } from "../dist/compile.js";
import { measureUsage } from "../dist/usage.js";

test("compiles blink", () => {
  const result = compileSketch("examples/blink.ino");
  assert.ok(existsSync(result.hexPath), `hex missing at ${result.hexPath}`);
  const hex = readFileSync(result.hexPath, "utf8");
  assert.ok(
    hex.startsWith(":"),
    "hex file should start with an Intel HEX record"
  );
});

// The break this catches: dropping the gc-sections flags from the build
// (or hashing anything but the flags, so a stale build gets served). blink
// is setup/loop + digital writes + delays, yet without
// -ffunction-sections/-fdata-sections/-Wl,--gc-sections the linker keeps
// the whole Arduino core — ~21 KB of unreachable tone/String/dtoa/malloc.
// With them the footprint is the sketch's own: ~2.4 KB measured, so the
// ceiling below leaves room for toolchain drift without hiding a regression.
test("gc-sections strips unreachable core code from blink", () => {
  const result = compileSketch("examples/blink.ino");
  const usage = measureUsage(result.elfPath);
  assert.ok(
    usage.flashUsed < 4096,
    `blink's footprint should be the sketch's (~2.4 KB), got ${usage.flashUsed} bytes — core code is not being stripped`
  );
});

test("surfaces compiler errors verbatim", () => {
  assert.throws(
    () => compileSketch("test/fixtures/compile-error.ino"),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      return err.message.includes("error:");
    }
  );
});

test("reports RAM overflow with a clear message and mega2560 hint for uno", () => {
  assert.throws(
    () => compileSketch("test/fixtures/ram-overflow.ino", "uno"),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.match(err.message, /too much RAM for uno/i);
      assert.match(err.message, /--chip mega2560/);
      assert.match(err.message, /2048 bytes available/);
      return true;
    }
  );
});

test("auto-prototypes late definitions", () => {
  const result = compileSketch("test/fixtures/late-definition.ino");
  assert.ok(existsSync(result.hexPath), `hex missing at ${result.hexPath}`);
});

test("cache invalidates on edit", () => {
  const first = compileSketch("examples/blink.ino");
  const second = compileSketch("examples/blink.ino");
  assert.equal(first.hexPath, second.hexPath, "same content → same cache dir");

  const dir = mkdtempSync(join(tmpdir(), "ardusim-cache-"));
  try {
    const edited = join(dir, "blink-edited.ino");
    writeFileSync(
      edited,
      readFileSync("examples/blink.ino", "utf8") + "\n// edited\n"
    );
    const third = compileSketch(edited);
    assert.notEqual(
      first.hexPath,
      third.hexPath,
      "edited content → different cache dir"
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// The vendored EEPROM library (header-only, from the same pinned 1.8.8
// release) must resolve via #include <EEPROM.h> — the idiomatic header
// every Arduino programmer reaches for.
test("compiles a sketch using the vendored EEPROM library", () => {
  const result = compileSketch("test/fixtures/eeprom-boot-counter.ino");
  assert.ok(existsSync(result.hexPath), `hex missing at ${result.hexPath}`);
});

// Compiling for the Mega uses avr-gcc -mmcu=atmega2560 and the mega variant.
// A 328P build of blink links ~2.4 KB; the ATmega2560 core (3-byte PCs,
// larger vector table) links ~4.7 KB, so the footprint catches a chip
// argument that is accepted but still compiles for the 328P.
test("compiles blink for mega2560", () => {
  const result = compileSketch("examples/blink.ino", "mega2560");
  assert.ok(existsSync(result.hexPath), `hex missing at ${result.hexPath}`);
  const hex = readFileSync(result.hexPath, "utf8");
  assert.ok(
    hex.startsWith(":"),
    "hex file should start with an Intel HEX record"
  );
  const usage = measureUsage(result.elfPath);
  assert.ok(
    usage.flashUsed > 4096,
    `mega2560 blink should link the ATmega2560 core (~4.7 KB), got ${usage.flashUsed} bytes`
  );
});

test("uno and mega2560 builds use different cache entries", () => {
  const uno = compileSketch("examples/blink.ino", "uno");
  const mega = compileSketch("examples/blink.ino", "mega2560");
  assert.notEqual(uno.hexPath, mega.hexPath, "chip must be part of the cache key");
  assert.notEqual(uno.buildDir, mega.buildDir);
});

test("repeated mega2560 builds reuse the cache", () => {
  const first = compileSketch("examples/blink.ino", "mega2560");
  const second = compileSketch("examples/blink.ino", "mega2560");
  assert.equal(first.hexPath, second.hexPath, "same chip + content → same cache dir");
});

test("default chip target is uno", () => {
  const implicit = compileSketch("examples/blink.ino");
  const explicit = compileSketch("examples/blink.ino", "uno");
  assert.equal(implicit.hexPath, explicit.hexPath, "omitted chip defaults to uno");
});

test("cache key differs when clock differs", () => {
  const at16 = compileSketch("examples/blink.ino", "uno", 16);
  const at8 = compileSketch("examples/blink.ino", "uno", 8);
  assert.notEqual(
    at16.hexPath,
    at8.hexPath,
    "different clock should produce a different cached build"
  );
  assert.ok(existsSync(at8.hexPath), `hex missing at ${at8.hexPath}`);
});

test("CHIP_TARGETS exposes uno-r4 metadata (arm/cortex-m4/48MHz) and keeps AVR defaults", () => {
  const uno = CHIP_TARGETS["uno"];
  const mega = CHIP_TARGETS["mega2560"];
  const r4 = CHIP_TARGETS["uno-r4"];

  assert.equal(uno.arch, "avr");
  assert.equal(uno.mcu, "atmega328p");
  assert.equal(uno.defaultClockMhz, 16);
  assert.equal(uno.fcpu, "16000000L");

  assert.equal(mega.arch, "avr");
  assert.equal(mega.mcu, "atmega2560");
  assert.equal(mega.defaultClockMhz, 16);
  assert.equal(mega.fcpu, "16000000L");

  assert.equal(r4.arch, "arm");
  assert.equal(r4.mcu, "cortex-m4");
  assert.equal(r4.defaultClockMhz, 48);
  assert.equal(r4.fcpu, "48000000L");
});
