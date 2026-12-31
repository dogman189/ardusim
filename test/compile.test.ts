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

test("compiles blink", () => {
  const result = compileSketch("examples/blink.ino");
  assert.ok(existsSync(result.hexPath), `hex missing at ${result.hexPath}`);
  const hex = readFileSync(result.hexPath, "utf8");
  assert.ok(
    hex.startsWith(":"),
    "hex file should start with an Intel HEX record"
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
