import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { compileSketch } from "../dist/compile.js";
import { createChip } from "../dist/chip.js";

// Keystone: millis()/delay() must be driven by simulated chip cycles
// (Timer0 overflow ISR in the vendored wiring.c), never wall clock.
//
// millis-counter.ino prints millis() once per simulated second. We run
// 5000 simulated ms and require:
//   - at least 4 complete serial lines
//   - the first value inside [990, 1120]  (Timer0 overflow period is
//     16384 cycles = 1.024 ms at 16 MHz; the band proves the prescaler
//     and overflow path are wired, not papered over)
//   - every consecutive delta inside [990, 1120]
test("chip keystone: Timer0-driven millis() over 5000 simulated ms", () => {
  const chip = createChip();
  const hexPath = compileSketch("examples/millis-counter.ino").hexPath;
  chip.loadHex(readFileSync(hexPath, "utf8"));

  const lines: number[] = [];
  let buffer = "";
  chip.onSerialData((text) => {
    buffer += text;
    let nl: number;
    while ((nl = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (line !== "") lines.push(Number(line));
    }
  });

  chip.runForSimulatedMs(5000);

  assert.ok(lines.length >= 4, `expected >= 4 serial lines, got ${lines.length}`);
  assert.ok(
    lines[0] >= 990 && lines[0] <= 1120,
    `first millis() value ${lines[0]} outside [990, 1120] — Timer0 path suspect`,
  );
  for (let i = 1; i < lines.length; i++) {
    const delta = lines[i] - lines[i - 1];
    assert.ok(
      delta >= 990 && delta <= 1120,
      `delta between lines ${i - 1} and ${i} is ${delta}, outside [990, 1120]`,
    );
  }
  // Sanity: simulated time advanced by ~5000 ms (chip-cycle clock, not wall clock)
  assert.ok(chip.getSimulatedMs() >= 4900 && chip.getSimulatedMs() <= 5100);
});

// Serial input: bytes queued before the sketch's setup() runs (RX not yet
// enabled) must survive in the FIFO and arrive at the real USART0 receive
// path once the sketch calls Serial.begin().
test("chip: serial input queued before boot reaches the sketch via Serial.read()", () => {
  const chip = createChip();
  const hexPath = compileSketch("examples/serial-echo.ino").hexPath;
  chip.loadHex(readFileSync(hexPath, "utf8"));

  const received: string[] = [];
  chip.onSerialData((text) => {
    received.push(text);
  });

  chip.writeSerialInput(Buffer.from("hi\n"));
  chip.runForSimulatedMs(100);

  const echoed = received.join("");
  assert.ok(
    echoed.includes("hi"),
    `expected the sketch to echo "hi" back, got ${JSON.stringify(echoed)}`,
  );
});

// Multi-append regression: appending while bytes remain unconsumed takes the
// compaction branch in writeSerialInput (tail copy + merged buffer). This is a
// normal production path — a second line typed while the first is still being
// pumped at baud rate, or any pipe whose writes arrive as separate data events.
// Pin the offset arithmetic: a broken merge would corrupt or drop piped input.
test("chip: serial input appended while unconsumed arrives in order", () => {
  const chip = createChip();
  const hexPath = compileSketch("examples/serial-echo.ino").hexPath;
  chip.loadHex(readFileSync(hexPath, "utf8"));

  const received: string[] = [];
  chip.onSerialData((text) => {
    received.push(text);
  });

  chip.writeSerialInput(Buffer.from("ab"));
  chip.writeSerialInput(Buffer.from("cd")); // compaction branch: tail unconsumed
  chip.runForSimulatedMs(100);

  const echoed = received.join("");
  assert.ok(
    echoed.includes("abcd"),
    `expected "abcd" in order from two appends, got ${JSON.stringify(echoed)}`,
  );
});
