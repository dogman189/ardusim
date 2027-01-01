import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ADCMuxInputType } from "avr8js";
import { compileSketch } from "../dist/compile.js";
import { createChip } from "../dist/chip.js";
import { megaAdcConfig } from "../dist/chipMega.js";

// Mega ADC config shape is the real MUX5 guard: avr8js decodes the channel as
// (ADMUX & 0x1f) | (ADCSRB bit 3 ? 0x20 : 0), masks with muxInputMask, and
// silently falls back to a 0 V constant for unknown keys — completing normally
// with a wrong reading instead of hanging. The Mega has 16 single-ended
// channels: 0-7 in the low MUX group and 8-15 behind MUX5 at keys 32-39.
test("megaAdcConfig exposes 16 SingleEnded channels keyed 0-7 and 32-39", () => {
  assert.equal(megaAdcConfig.numChannels, 16);
  assert.equal(megaAdcConfig.muxInputMask, 0x3f);

  const keys = Object.keys(megaAdcConfig.muxChannels)
    .map(Number)
    .sort((a, b) => a - b);
  const expectedKeys = [
    ...Array.from({ length: 8 }, (_, i) => i),
    ...Array.from({ length: 8 }, (_, i) => i + 32),
  ];
  assert.deepEqual(
    keys,
    expectedKeys,
    `expected muxChannels keys ${JSON.stringify(expectedKeys)}, got ${JSON.stringify(keys)}`,
  );

  for (const key of keys) {
    const entry = megaAdcConfig.muxChannels[key];
    assert.equal(
      entry.type,
      ADCMuxInputType.SingleEnded,
      `muxChannels[${key}] should be SingleEnded`,
    );
    assert.equal(
      entry.channel,
      key < 8 ? key : key - 24,
      `muxChannels[${key}] should map to ADC channel ${key < 8 ? key : key - 24}`,
    );
  }
});

// Behavioral MUX5 proof: mega-adc.ino reads A0 (D54 -> channel 0) and A10
// (D64 -> core does pin -= 54 -> channel 10 -> MUX5 set, ADMUX = 2 ->
// avr8js decodes 0x22 = 34 -> muxChannels[34] = SingleEnded channel 10).
// The vendored core's analogRead busy-polls ADCSRA.ADSC/ADIF, so a broken ADC
// path hangs the sketch and neither line is printed. Values are not pinned —
// undriven channels read 0 — only that both conversions complete and print.
test("mega2560 analogRead completes for A0 and A10 (MUX5)", () => {
  const chip = createChip({ chip: "mega2560" });
  const hexPath = compileSketch("test/fixtures/mega-adc.ino", "mega2560").hexPath;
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

  assert.ok(
    lines.some((line) => /^a0:\d+$/.test(line)),
    `expected an "a0:<number>" line, got ${JSON.stringify(lines)}`,
  );
  assert.ok(
    lines.some((line) => /^a10:\d+$/.test(line)),
    `expected an "a10:<number>" line, got ${JSON.stringify(lines)}`,
  );
});
