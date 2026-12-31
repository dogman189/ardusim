import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { compileSketch } from "../dist/compile.js";
import { createChip } from "../dist/chip.js";

// analogRead proof: adc-read.ino prints analogRead(A0) once in setup().
// The vendored core's analogRead busy-polls ADCSRA's ADIF flag — a missing
// or broken ADC completion path would hang the sketch forever (the while
// loop never exits). avr8js's AVRADC completes the conversion after
// sampleCycles and sets ADIF; undriven channels read 0 by default
// (channelValues[ch] ?? 0), so the polling loop must complete in sim and
// print exactly one numeric line. The value is NOT pinned — what is proven
// is completion, not the level.
test("analogRead completes on the virtual ADC", () => {
  const chip = createChip();
  const hexPath = compileSketch("examples/adc-read.ino").hexPath;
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

  chip.runForSimulatedMs(200);

  const numeric = lines.filter((line) => /^\d+$/.test(line));
  assert.equal(
    numeric.length,
    1,
    `expected exactly one numeric line, got ${JSON.stringify(lines)}`,
  );
});
