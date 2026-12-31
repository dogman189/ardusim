import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { compileSketch } from "../dist/compile.js";
import { createChip } from "../dist/chip.js";
import { ioMap } from "../dist/ioMap.js";

// analogWrite PWM proof: pwm-fade.ino ramps pin 9 (OC1A, Timer1 channel A)
// from duty 0 to 250 in steps of 5, printing each duty.
//
// Expected register state copied from the vendored source —
// vendor/arduino-core/cores/arduino/wiring_analog.c, TIMER1A case:
//   sbi(TCCR1A, COM1A1);   // COM1A1 = bit 7 (iom328p.h) -> 0b1000_0000
//   OCR1A = val;
// (val == 0 routes through digitalWrite -> turnOffPWM instead, clearing
// COM1A1; the peek happens at 3000 simulated ms, ~940 ms into the third
// ramp — a non-zero duty step. avr8js is deterministic, so this landing
// point is fixed, not lucky.)
test("analogWrite drives Timer1 compare mode on pin 9", () => {
  const chip = createChip();
  const hexPath = compileSketch("examples/pwm-fade.ino").hexPath;
  chip.loadHex(readFileSync(hexPath, "utf8"));

  const lines: string[] = [];
  let buffer = "";
  chip.onSerialData((text) => {
    buffer += text;
    let nl: number;
    while ((nl = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (line !== "") lines.push(line);
    }
  });

  chip.runForSimulatedMs(3000);

  // The ramp executed: serial lines begin 0, 5, 10, ...
  const expected = ["0", "5", "10", "15", "20", "25", "30", "35", "40", "45"];
  assert.deepEqual(
    lines.slice(0, 10),
    expected,
    `ramp lines: ${JSON.stringify(lines.slice(0, 15))}`,
  );

  // Timer1 compare mode on OC1A: COM1A1 set, COM1A0 clear (non-inverting).
  // Bit positions per iom328p.h: COM1A1 = 7, COM1A0 = 6.
  const tccr1a = chip.peek(ioMap.TCCR1A);
  assert.equal(
    tccr1a & 0b1100_0000,
    0b1000_0000,
    `TCCR1A = 0x${tccr1a.toString(16).padStart(2, "0")} — expected COM1A1 set, COM1A0 clear ` +
      `(0x80) per wiring_analog.c TIMER1A case + iom328p.h`,
  );
});
