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
import { compileSketch } from "../dist/compile.js";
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
