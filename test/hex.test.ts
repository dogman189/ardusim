import { test } from "node:test";
import assert from "node:assert/strict";
import { decodeHex } from "../dist/hex.js";

// Synthetic Intel HEX fixtures: no avr-gcc needed. The type-04 record moves
// the segment base to 0x10000 (value 0x0001 << 16), letting Mega-sized
// (>64 KB) sketches decode; the type-05 line sits at offset 0 of that base
// and must be ignored rather than treated as data.

const FIXTURE = [
  ":03000000AABBCCCC",
  ":020000040001F9",
  ":03000000DDEEFF33",
  ":0300000511223392",
].join("\n");

test("hex: type-04 extended address records decode past 64 KB and type-05 is skipped", () => {
  const flash = decodeHex(FIXTURE);
  assert.equal(flash[0], 0xbbaa, "bytes AA BB at 0x0000 pack little-endian");
  assert.equal(flash[0x8000], 0xeedd, "bytes DD EE at 0x10000 pack little-endian");
});

test("hex: unknown record types throw", () => {
  assert.throws(() => decodeHex(":020000020001FB\n"), /record type/i);
});

test("hex: empty input decodes to at least one zero word", () => {
  const flash = decodeHex("");
  assert.equal(flash.length, 1);
  assert.equal(flash[0], 0);
});
