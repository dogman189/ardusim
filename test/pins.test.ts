import { test } from "node:test";
import assert from "node:assert/strict";
import { megaPinMap, unoPinMap, LED_BUILTIN } from "../dist/pins.js";
import {
  unoR4PinMap,
  UNO_R4_LED_BUILTIN,
  RA_PORT_BASE,
  RA_PORT_STRIDE,
  RA_PCNTR1_OFFSET,
  RA_PCNTR2_OFFSET,
  raPortBase,
  raPodrBit,
  raPdrBit,
} from "../dist/pinsUnoR4.js";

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

// Uno R4 Minima (Renesas RA4M1) pin map.
// Source of truth: ArduinoCore-renesas variants/MINIMA/variant.cpp.
// RA4M1 port register stride: PORTm base = 0x40040000 + 0x20*m
// PCNTR1 @ +0x00 (PODR upper 16 / PDR lower 16), PCNTR2 @ +0x04 (EIDR/PIDR upper 16).

test("pins: unoR4PinMap covers D0-D19 (digital + A0-A5)", () => {
  assert.equal(unoR4PinMap.length, 20);
});

test("pins: unoR4PinMap has no duplicate port+bit pairs", () => {
  const seen = new Set<string>();
  for (let pin = 0; pin < unoR4PinMap.length; pin++) {
    const { port, bit } = unoR4PinMap[pin];
    const key = `P${port}_${bit}`;
    assert.ok(!seen.has(key), `pin ${pin} duplicates ${key}`);
    seen.add(key);
  }
});

test("pins: unoR4PinMap D0-D13 match real Minima mapping", () => {
  const expected: Array<[number, number, number]> = [
    [0, 3, 1],   // D0  = P301
    [1, 3, 2],   // D1  = P302
    [2, 1, 5],   // D2  = P105
    [3, 1, 4],   // D3  = P104
    [4, 1, 3],   // D4  = P103
    [5, 1, 2],   // D5  = P102
    [6, 1, 6],   // D6  = P106
    [7, 1, 7],   // D7  = P107
    [8, 3, 4],   // D8  = P304
    [9, 3, 3],   // D9  = P303
    [10, 1, 12], // D10 = P112
    [11, 1, 9],  // D11 = P109
    [12, 1, 10], // D12 = P110
    [13, 1, 11], // D13 = P111 (LED_BUILTIN)
  ];
  for (const [pin, port, bit] of expected) {
    assert.deepEqual(unoR4PinMap[pin], { port, bit }, `pin D${pin}`);
  }
});

test("pins: unoR4PinMap D14-D19 (A0-A5) match real Minima mapping", () => {
  const expected: Array<[number, number, number]> = [
    [14, 0, 14], // A0 = P014
    [15, 0, 0],  // A1 = P000
    [16, 0, 1],  // A2 = P001
    [17, 0, 2],  // A3 = P002
    [18, 1, 1],  // A4 = P101
    [19, 1, 0],  // A5 = P100
  ];
  for (const [pin, port, bit] of expected) {
    assert.deepEqual(unoR4PinMap[pin], { port, bit }, `pin D${pin}/A${pin - 14}`);
  }
});

test("pins: UNO_R4_LED_BUILTIN is D13 (P111 port 1 bit 11)", () => {
  assert.equal(UNO_R4_LED_BUILTIN, 13);
  assert.deepEqual(unoR4PinMap[UNO_R4_LED_BUILTIN], { port: 1, bit: 11 });
});

test("pins: every unoR4PinMap entry has valid RA4M1 port index and bit", () => {
  for (let pin = 0; pin < unoR4PinMap.length; pin++) {
    const { port, bit } = unoR4PinMap[pin];
    assert.ok(Number.isInteger(port) && port >= 0 && port <= 5, `pin ${pin} port ${port}`);
    assert.ok(Number.isInteger(bit) && bit >= 0 && bit <= 15, `pin ${pin} bit ${bit}`);
  }
});

test("pins: RA4M1 port register helpers match GPIO layout", () => {
  assert.equal(RA_PORT_BASE, 0x4004_0000);
  assert.equal(RA_PORT_STRIDE, 0x20);
  assert.equal(RA_PCNTR1_OFFSET, 0x00);
  assert.equal(RA_PCNTR2_OFFSET, 0x04);
  assert.equal(raPortBase(0), 0x4004_0000);
  assert.equal(raPortBase(1), 0x4004_0020);
  assert.equal(raPortBase(3), 0x4004_0060);
  // PODR is upper 16 bits of PCNTR1, PDR/PIDR are lower 16 bits.
  assert.equal(raPodrBit(2), 18); // D13=P111 -> PODR bit 27, PDR bit 11
  assert.equal(raPodrBit(11), 27);
  assert.equal(raPdrBit(11), 11);
  assert.equal(raPdrBit(0), 0);
});
