import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { compileSketch } from "../dist/compile.js";
import { createChip } from "../dist/chip.js";
import { hasQemuArduinoUnoR4 } from "../dist/chipRenesasQemu.js";

function hasArmToolchain(): boolean {
  const r = spawnSync("arm-none-eabi-g++", ["--version"], { encoding: "utf8" });
  return r.status === 0;
}

const canRun = hasArmToolchain() && hasQemuArduinoUnoR4();
const skipReason = !hasArmToolchain()
  ? "arm-none-eabi-g++ not available on PATH"
  : !hasQemuArduinoUnoR4()
    ? "qemu-system-arm with -M arduino-uno-r4 not available (install iory/qemu-arduino-uno-r4)"
    : false;

test("uno-r4 QEMU runtime: runs serial hello and stops on duration", { skip: skipReason }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "ardusim-r4-"));
  try {
    const sketch = join(dir, "hello.ino");
    writeFileSync(sketch, [
      "void setup() {",
      "  Serial.begin(115200);",
      "  Serial.print(\"hello\");",
      "}",
      "void loop() {}",
      "",
    ].join("\n"));

    const compiled = compileSketch(sketch, "uno-r4");
    const chip = createChip({ chip: "uno-r4" });
    const out: string[] = [];
    chip.onSerialData((t) => out.push(t));

    await chip.loadElf!(compiled.elfPath);

    const start = Date.now();
    // Functional timing: run in chunks, wall-clock paced by backend.
    // Give it generous wall time for QEMU boot + execution.
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline && !out.join("").includes("hello")) {
      await chip.runForSimulatedMs(100);
    }
    const elapsed = Date.now() - start;

    await chip.close?.();

    assert.ok(out.join("").includes("hello"), `expected serial output to contain "hello", got: ${JSON.stringify(out.join(""))}`);
    // Duration/stop: we bounded the loop and closed; elapsed should be bounded (not hung).
    assert.ok(elapsed < 15000, `run took too long (${elapsed}ms)`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("uno-r4 QEMU runtime: serial echo over stdin/stdout", { skip: skipReason }, async () => {
  const compiled = compileSketch("examples/serial-echo.ino", "uno-r4");
  const chip = createChip({ chip: "uno-r4" });
  const out: string[] = [];
  chip.onSerialData((t) => out.push(t));

  await chip.loadElf!(compiled.elfPath);

  // Let it boot (Serial.begin in setup).
  await chip.runForSimulatedMs(3000);

  chip.writeSerialInput(Buffer.from("hi\n"));
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline && !out.join("").includes("hi")) {
    await chip.runForSimulatedMs(100);
  }

  await chip.close?.();

  const echoed = out.join("");
  assert.ok(echoed.includes("hi"), `expected echo of "hi", got: ${JSON.stringify(echoed)}`);
});

test("uno-r4 QEMU runtime: missing qemu gives actionable error", { skip: hasQemuArduinoUnoR4() ? "qemu present on this machine" : false }, async () => {
  // On this machine qemu is absent, so the prerequisite check must fail clearly.
  await assert.rejects(
    async () => createChip({ chip: "uno-r4" }).loadElf!("dummy.elf"),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.match(err.message, /qemu-system-arm/);
      assert.match(err.message, /arduino-uno-r4/);
      assert.match(err.message, /iory\/qemu-arduino-uno-r4/);
      return true;
    }
  );
});

test("uno-r4 QEMU runtime: blink on D13 emits pin trace transitions", { skip: skipReason }, async () => {
  const compiled = compileSketch("examples/blink.ino", "uno-r4");
  const chip = createChip({ chip: "uno-r4" });
  const events: { pin: number; level: 0 | 1; t: number }[] = [];
  chip.onPinChange((pin, level, simTimeMs) => {
    if (pin === 13) events.push({ pin, level, t: simTimeMs });
  });

  await chip.loadElf!(compiled.elfPath);

  // Run for ~6 simulated seconds; blink toggles every 1000ms.
  // Polling happens at runForSimulatedMs chunk boundaries.
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline && chip.getSimulatedMs() < 6000 && events.length < 4) {
    await chip.runForSimulatedMs(100);
  }

  await chip.close?.();

  assert.ok(events.length >= 2, `expected >= 2 pin-13 transitions, got ${events.length}: ${JSON.stringify(events)}`);
  for (let i = 1; i < events.length; i++) {
    assert.notEqual(events[i].level, events[i - 1].level, `transition ${i} did not toggle`);
  }
  for (const e of events) {
    assert.equal(e.pin, 13);
    assert.ok(e.level === 0 || e.level === 1);
  }
});

test("uno-r4 QEMU runtime: surfaces early qemu exit with stderr", async () => {
  // Fake qemu-system-arm: advertises the arduino-uno-r4 machine but exits immediately on run.
  const dir = mkdtempSync(join(tmpdir(), "ardusim-fakeqemu-"));
  try {
    const bin = join(dir, "qemu-system-arm");
    writeFileSync(bin, `#!/bin/sh
if [ "$1" = "--version" ]; then echo "fake qemu 0.0"; exit 0; fi
if [ "$1" = "-M" ] && [ "$2" = "help" ]; then echo "arduino-uno-r4"; exit 0; fi
echo "qemu: fatal: bad kernel image" 1>&2
exit 2
`, { mode: 0o755 });

    const r = spawnSync(process.execPath, ["--input-type=module", "-e", `
      import { createChip } from ${JSON.stringify(join(process.cwd(), "dist/chip.js"))};
      const chip = createChip({ chip: "uno-r4" });
      try {
        await chip.loadElf("dummy.elf");
        console.log("NO_ERROR");
      } catch (e) {
        console.log(e instanceof Error ? e.message : String(e));
      }
    `], {
      encoding: "utf8",
      env: { ...process.env, PATH: `${dir}:${process.env.PATH ?? ""}` },
      cwd: process.cwd(),
    });

    const out = (r.stdout ?? "") + (r.stderr ?? "");
    assert.doesNotMatch(out, /NO_ERROR/, `expected error, got: ${out}`);
    assert.match(out, /exited unexpectedly/);
    assert.match(out, /bad kernel image/);
    assert.match(out, /exit code 2/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
