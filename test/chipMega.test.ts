import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { compileSketch } from "../dist/compile.js";
import { createChip } from "../dist/chip.js";

// Keystone smoke for the ATmega2560 assembly: blink.ino drives pin 13
// (LED_BUILTIN = PB7 on the Mega) and delay() must be driven by the Mega's
// Timer0 overflow vector (0x2E) through 22-bit interrupt frames. If the
// vector address or frame size is wrong, delay() never returns and the
// pin never toggles.
test("chipMega keystone: blink toggles pin 13 and millis() advances", () => {
  const chip = createChip({ chip: "mega2560" });
  const hexPath = compileSketch("examples/blink.ino", "mega2560").hexPath;
  chip.loadHex(readFileSync(hexPath, "utf8"));

  const events: { level: 0 | 1; t: number }[] = [];
  chip.onPinChange((pin, level, simTimeMs) => {
    if (pin === 13) events.push({ level, t: simTimeMs });
  });

  chip.runForSimulatedMs(5000);
  const early = events.filter((e) => e.t <= 3000);
  assert.ok(
    early.length >= 3,
    `expected >= 3 pin-13 transitions within first 3000 ms, got ${early.length}`,
  );
  assert.deepEqual(
    early.slice(0, 3).map((e) => e.level),
    [1, 0, 1],
    "pin 13 should toggle HIGH -> LOW -> HIGH",
  );

  const ms = chip.getSimulatedMs();
  assert.ok(
    ms >= 4900 && ms <= 5100,
    `simulated time ${ms} outside [4900, 5100]`,
  );
});

// Serial echo on USART0: bytes queued before boot must survive until
// Serial.begin() enables RX, then echo back through USART0's TX path into
// the host serial callback.
test("chipMega: serial input queues before boot and echoes via USART0", () => {
  const chip = createChip({ chip: "mega2560" });
  const hexPath = compileSketch("examples/serial-echo.ino", "mega2560").hexPath;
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
