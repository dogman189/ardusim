import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { compileSketch } from "../dist/compile.js";
import { createChip } from "../dist/chip.js";

// Two external-interrupt paths on the Mega: pin 2 is PE4 = INT4 (EICRB 0x6A),
// pin 21 is PD0 = INT0 (EICRA 0x69). The fixture attaches FALLING handlers via
// digitalPinToInterrupt() so the vendored core owns the Arduino-pin→INT mapping.
//
// avr8js does not model pullup HIGH on the PIN register, so each "press" is an
// explicit HIGH (released) then LOW (pressed) drive — a real falling edge.
test("mega2560 external interrupts fire on INT4 (D2) and INT0 (D21)", () => {
  const chip = createChip({ chip: "mega2560" });
  const hexPath = compileSketch("test/fixtures/mega-interrupts.ino", "mega2560").hexPath;
  chip.loadHex(readFileSync(hexPath, "utf8"));

  let captured = "";
  chip.onSerialData((text) => {
    captured += text;
  });

  // 1. Boot: no edges driven, so neither ISR has fired.
  chip.runForSimulatedMs(500);
  assert.equal(
    /A:|B:/.test(captured),
    false,
    `expected no A:/B: output before any edge, got: ${JSON.stringify(captured)}`,
  );

  // 2. Falling edge on pin 2 (INT4 / PE4) -> countA becomes 1; pin 21 untouched.
  const beforeA = captured.length;
  chip.setPin(2, 1);
  chip.setPin(2, 0);
  chip.runForSimulatedMs(500);
  const afterA = captured.slice(beforeA);
  assert.ok(
    afterA.includes("A:1"),
    `expected A:1 after falling edge on D2, got: ${JSON.stringify(afterA)}`,
  );
  assert.equal(
    /B:/.test(afterA),
    false,
    `expected no B: line after only D2 edge (no cross-fire), got: ${JSON.stringify(afterA)}`,
  );

  // 3. Falling edge on pin 21 (INT0 / PD0) -> countB becomes 1.
  const beforeB = captured.length;
  chip.setPin(21, 1);
  chip.setPin(21, 0);
  chip.runForSimulatedMs(500);
  const afterB = captured.slice(beforeB);
  assert.ok(
    afterB.includes("B:1"),
    `expected B:1 after falling edge on D21, got: ${JSON.stringify(afterB)}`,
  );
});
