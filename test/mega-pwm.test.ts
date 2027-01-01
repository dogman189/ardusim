import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { compileSketch } from "../dist/compile.js";
import { createChip } from "../dist/chip.js";
import { ioMap } from "../dist/ioMap.js";

// Mega PWM proof: mega-pwm.ino calls analogWrite(9, 200) every 10 ms.
// D9 = PH6 = TIMER2B on the Mega (variant pins_arduino.h). The vendored
// wiring_analog.c TIMER2B case sets COM2B1 (TCCR2A bit 5) and OCR2B = val;
// avr8js drives PH6 via timerOverridePin, so the pin level toggles at the
// compare match every PWM period.
test("mega2560 analogWrite drives Timer2B compare mode on pin 9", () => {
  const chip = createChip({ chip: "mega2560" });
  const hexPath = compileSketch("test/fixtures/mega-pwm.ino", "mega2560").hexPath;
  chip.loadHex(readFileSync(hexPath, "utf8"));

  const levels: (0 | 1)[] = [];
  let transitions = 0;
  chip.onPinChange((pin, level) => {
    if (pin === 9) {
      levels.push(level);
      transitions++;
    }
  });

  chip.runForSimulatedMs(50);

  assert.ok(
    levels.includes(1) && levels.includes(0),
    `expected D9 to show both HIGH and LOW over 50 ms, saw ${JSON.stringify(levels.slice(0, 10))}`,
  );
  assert.ok(
    transitions >= 4,
    `expected repeated PWM transitions on D9, got ${transitions}`,
  );

  // Timer2 compare mode on OC2B (= PH6 = D9): COM2B1 set, COM2B0 clear
  // (non-inverting). Bit positions per iomxx0_1.h: COM2B1 = 5, COM2B0 = 4.
  const tccr2a = chip.peek(ioMap.TCCR2A);
  assert.equal(
    tccr2a & 0b0011_0000,
    0b0010_0000,
    `TCCR2A = 0x${tccr2a.toString(16).padStart(2, "0")} — expected COM2B1 set, COM2B0 clear ` +
      `(0x20) per wiring_analog.c TIMER2B case + iomxx0_1.h`,
  );
});
