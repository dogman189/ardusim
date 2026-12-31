import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { compileSketch } from "../dist/compile.js";
import { createChip } from "../dist/chip.js";
import { formatPinChange } from "../dist/trace.js";

// Pin-transition formatting: the CLI (task 8) traces pins to stderr with
// --pins; this function is the single source of truth for the line shape.
test("formatPinChange renders a pin transition line", () => {
  assert.equal(formatPinChange(13, 0, 1000), "[1000ms] pin 13 -> LOW");
  assert.equal(formatPinChange(13, 1, 1000), "[1000ms] pin 13 -> HIGH");
});

// Blink proof on virtual GPIO: blink.ino toggles LED_BUILTIN (pin 13)
// around delay(1000). Over 5000 simulated ms we require:
//   - at least 4 pin-13 transitions (the chip's PIN-register listener fires
//     on real level changes, not DDR/register noise)
//   - levels strictly alternate (every transition is a real toggle)
//   - every consecutive gap inside [990, 1120] ms — delay(1000) consumed
//     ~1000 ms of simulated chip cycles (Timer0-driven, not wall clock)
test("blink toggles pin 13 with Timer0-timed gaps", () => {
  const chip = createChip();
  const hexPath = compileSketch("examples/blink.ino").hexPath;
  chip.loadHex(readFileSync(hexPath, "utf8"));

  const events: { level: 0 | 1; t: number }[] = [];
  chip.onPinChange((pin, level, simTimeMs) => {
    if (pin === 13) events.push({ level, t: simTimeMs });
  });

  chip.runForSimulatedMs(5000);

  assert.ok(events.length >= 4, `expected >= 4 pin-13 events, got ${events.length}`);
  for (let i = 1; i < events.length; i++) {
    assert.ok(
      events[i].level !== events[i - 1].level,
      `event ${i} did not toggle (level ${events[i].level} twice in a row)`,
    );
    const gap = events[i].t - events[i - 1].t;
    assert.ok(
      gap >= 990 && gap <= 1120,
      `gap between events ${i - 1} and ${i} is ${gap.toFixed(3)} ms, outside [990, 1120]`,
    );
  }
});
