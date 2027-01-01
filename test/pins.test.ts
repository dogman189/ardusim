import { test } from "node:test";
import assert from "node:assert/strict";
import { megaPinMap, unoPinMap, LED_BUILTIN } from "../dist/pins.js";

// Mega pin map: 70 digital pins across ports A-L (the 2560 has no port I).
// Assignments follow vendor/arduino-core/variants/mega/pins_arduino.h.

test("pins: megaPinMap has all 70 digital pins", () => {
  assert.equal(megaPinMap.length, 70);
});

test("pins: megaPinMap has no duplicate port+bit pairs", () => {
  const seen = new Set<string>();
  for (let pin = 0; pin < megaPinMap.length; pin++) {
    const { port, bit } = megaPinMap[pin];
    const key = `P${port}${bit}`;
    assert.ok(!seen.has(key), `pin ${pin} duplicates ${key}`);
    seen.add(key);
  }
});

test("pins: megaPinMap spot checks", () => {
  const expected: Array<[number, string, number]> = [
    [0, "E", 0],
    [2, "E", 4],
    [13, "B", 7],
    [21, "D", 0],
    [49, "L", 0],
    [54, "F", 0],
    [62, "K", 0],
    [69, "K", 7],
  ];
  for (const [pin, port, bit] of expected) {
    assert.deepEqual(megaPinMap[pin], { port, bit }, `pin ${pin}`);
  }
});

test("pins: every megaPinMap entry is port A-L (never I) with bit 0-7", () => {
  for (let pin = 0; pin < megaPinMap.length; pin++) {
    const { port, bit } = megaPinMap[pin];
    assert.match(port, /^[A-L]$/, `pin ${pin} port ${port}`);
    assert.notEqual(port, "I", `pin ${pin} uses missing port I`);
    assert.ok(Number.isInteger(bit) && bit >= 0 && bit <= 7, `pin ${pin} bit ${bit}`);
  }
});

test("pins: Uno map and LED_BUILTIN unchanged", () => {
  assert.equal(LED_BUILTIN, 13);
  assert.equal(unoPinMap.length, 22);
  assert.deepEqual(unoPinMap[13], { port: "B", bit: 5 });
});
