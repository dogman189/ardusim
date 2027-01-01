import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { EEPROMMemoryBackend } from "avr8js";
import { compileSketch } from "../dist/compile.js";
import { createChip } from "../dist/chip.js";

// Proves the Mega EEPROM wiring at 4 KB: EEARH (0x42) + EEARL compose a 12-bit
// address (avr8js does (EEARH << 8) | EEARL), and eepromReadyInterrupt 0x3C is
// the Mega EE_READY vector. Address 4000 = 0x0FA0 exercises EEARH.
//
// The backend is seeded so address 160 (0x00A0, the low-byte alias of 4000 when
// EEARH is ignored) holds a sentinel 0x5A. A correct 16-bit address write/read
// touches 4000 only and returns 0xA5 (165); a broken EEARH would hit 160 and
// return 0x5A (90), failing the assertion.
test("mega2560 EEPROM round-trip at 4 KB (address 4000)", () => {
  const eepromBackend = new EEPROMMemoryBackend(4096);
  // Seed the low-byte alias to detect a missing EEARH.
  eepromBackend.memory[160] = 0x5a;

  const chip = createChip({
    chip: "mega2560",
    eepromBackend,
  });
  const hexPath = compileSketch("test/fixtures/mega-eeprom.ino", "mega2560").hexPath;
  chip.loadHex(readFileSync(hexPath, "utf8"));

  let out = "";
  chip.onSerialData((text) => {
    out += text;
  });

  chip.runForSimulatedMs(500);

  assert.ok(
    out.includes("eeprom:165"),
    `expected "eeprom:165" (0xA5 at address 4000), got ${JSON.stringify(out)}`,
  );
  // Confirm the write landed at the 16-bit address, not the low-byte alias.
  assert.equal(eepromBackend.memory[4000], 0xa5, "address 4000 should hold 0xA5");
  assert.equal(eepromBackend.memory[160], 0x5a, "low-byte alias 160 must be untouched");
});
