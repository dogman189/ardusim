import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { compileSketch } from "../dist/compile.js";
import { createChip } from "../dist/chip.js";

// External interrupt proof: button-interrupt.ino attaches a FALLING ISR on
// pin 2 (INT0). avr8js detects the edge inside the GPIO port: setPin()
// changes the PIN register, toggleInterrupt() compares EICRA/EIMSK and
// flags INT0 for delivery on the next tick.
//
// Note: avr8js does not model pullup HIGH on the PIN register (external
// pinValue defaults LOW), so the test reproduces a real button with
// INPUT_PULLUP: drive HIGH (released), then LOW (pressed) — a genuine
// falling edge, not a no-op write of the level the pin already reads at.
test("external interrupt fires on a driven falling edge (INT0, pin 2)", () => {
  const chip = createChip();
  const hexPath = compileSketch("examples/button-interrupt.ino").hexPath;
  chip.loadHex(readFileSync(hexPath, "utf8"));

  let captured = "";
  chip.onSerialData((text) => {
    captured += text;
  });

  // Boot + first loop passes: the sketch prints count:0.
  chip.runForSimulatedMs(500);
  assert.ok(
    captured.includes("count:0"),
    `expected count:0 in output, got: ${JSON.stringify(captured)}`,
  );

  // Button press: released (HIGH) -> pressed (LOW) = falling edge on INT0.
  const beforeEdge = captured.length;
  chip.setPin(2, 1);
  chip.setPin(2, 0);
  chip.runForSimulatedMs(500);

  const afterEdge = captured.slice(beforeEdge);
  assert.ok(
    afterEdge.includes("count:1"),
    `expected count:1 after the falling edge, got: ${JSON.stringify(afterEdge)}`,
  );
});
