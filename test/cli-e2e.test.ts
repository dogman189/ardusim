import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { compileSketch } from "../dist/compile.js";
import { EEPROM_BYTES } from "../dist/chip.js";

// End-to-end: spawn the built CLI (dist/cli.js) exactly as a user would.
// Sketches are compiled in-process first so the spawned CLI hits the hex
// cache instead of racing avr-gcc.

const cliPath = fileURLToPath(new URL("../dist/cli.js", import.meta.url));

interface CliResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

function runCli(args: string[]): Promise<CliResult> {
  const child = spawn(process.execPath, [cliPath, ...args]);
  const result: CliResult = { code: null, stdout: "", stderr: "" };
  child.stdout!.setEncoding("utf8");
  child.stderr!.setEncoding("utf8");
  child.stdout!.on("data", (chunk) => {
    result.stdout += chunk;
  });
  child.stderr!.on("data", (chunk) => {
    result.stderr += chunk;
  });
  return new Promise((resolve) => {
    child.on("close", (code) => {
      result.code = code;
      resolve(result);
    });
  });
}

test("e2e: run blink traces pin 13 to stderr", async () => {
  compileSketch("examples/blink.ino"); // warm the hex cache
  const res = await runCli(["run", "examples/blink.ino", "--duration", "3", "--pins", "13"]);
  const traceLines = res.stderr
    .split("\n")
    .filter((line) => /\[\d+(?:\.\d+)?ms\] pin 13 -> (?:HIGH|LOW)/.test(line));
  assert.ok(
    traceLines.length >= 3,
    `expected >= 3 pin-13 trace lines, got ${traceLines.length}\nstderr: ${res.stderr}`,
  );
  assert.equal(res.code, 0, `stderr: ${res.stderr}`);
});

test("e2e: run millis-counter prints numeric lines with ~1000 ms deltas", async () => {
  compileSketch("examples/millis-counter.ino");
  const res = await runCli(["run", "examples/millis-counter.ino", "--duration", "5"]);
  const values = res.stdout
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => /^\d+$/.test(line))
    .map(Number);
  assert.ok(values.length >= 4, `expected >= 4 numeric lines, got ${values.length}\nstdout: ${res.stdout}`);
  for (let i = 1; i < values.length; i++) {
    const delta = values[i] - values[i - 1];
    assert.ok(
      delta >= 990 && delta <= 1120,
      `delta between lines ${i - 1} and ${i} is ${delta}, outside [990, 1120]`,
    );
  }
  assert.equal(res.code, 0);
});

test("e2e: SIGINT on unbounded run exits 0 with clean stderr", async () => {
  compileSketch("examples/millis-counter.ino");
  const child = spawn(process.execPath, [cliPath, "run", "examples/millis-counter.ino"]);
  let stderr = "";
  child.stderr!.setEncoding("utf8");
  child.stderr!.on("data", (chunk) => {
    stderr += chunk;
  });
  const closed = new Promise<number | null>((resolve) => child.on("close", resolve));

  const killer = setTimeout(() => child.kill("SIGINT"), 300);
  let guardId: NodeJS.Timeout | undefined;
  const guard = new Promise<never>((_, reject) => {
    guardId = setTimeout(() => reject(new Error("CLI did not exit within 2 s of SIGINT")), 2000);
  });

  try {
    const code = await Promise.race([closed, guard]);
    assert.equal(code, 0, "expected exit 0 after SIGINT");
    assert.ok(!/Error:/.test(stderr), `stderr should not contain "Error:": ${stderr}`);
  } finally {
    clearTimeout(killer);
    clearTimeout(guardId);
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGKILL");
    }
  }
});

test("e2e: --realtime throttles simulation to wall clock", async () => {
  compileSketch("examples/blink.ino");
  const started = performance.now();
  const res = await runCli(["run", "examples/blink.ino", "--duration", "2", "--realtime"]);
  const wallMs = performance.now() - started;
  assert.ok(
    wallMs >= 1500,
    `wall time ${wallMs.toFixed(0)} ms < 1500 ms — realtime throttle suspect ` +
      `(unthrottled 2 s of sim would finish in well under that)`,
  );
  assert.equal(res.code, 0);
});

test("e2e: compile prints the hex path", async () => {
  const res = await runCli(["compile", "examples/blink.ino"]);
  assert.match(res.stdout.trim(), /sketch\.hex$/);
  assert.equal(res.code, 0);
});

test("e2e: stdin typed into a running sketch reaches Serial (echo round trip)", async () => {
  compileSketch("examples/serial-echo.ino"); // warm the hex cache
  const child = spawn(process.execPath, [cliPath, "run", "examples/serial-echo.ino", "--duration", "5"]);
  let stdout = "";
  child.stdout!.setEncoding("utf8");
  child.stdout!.on("data", (chunk) => {
    stdout += chunk;
  });
  child.stdin!.write("hello\n");
  child.stdin!.end();
  const code = await new Promise<number | null>((resolve) => child.on("close", resolve));
  assert.ok(
    stdout.includes("hello"),
    `expected the sketch to echo "hello" back: ${JSON.stringify(stdout)}`,
  );
  assert.equal(code, 0);
});

test("e2e: a long line typed at full pipe speed arrives byte-for-byte", async () => {
  compileSketch("examples/serial-echo.ino");
  const line = "the quick brown fox jumps over the lazy dog 0123456789";
  const child = spawn(process.execPath, [cliPath, "run", "examples/serial-echo.ino", "--duration", "5"]);
  let stdout = "";
  child.stdout!.setEncoding("utf8");
  child.stdout!.on("data", (chunk) => {
    stdout += chunk;
  });
  child.stdin!.write(line + "\n");
  child.stdin!.end();
  const code = await new Promise<number | null>((resolve) => child.on("close", resolve));
  assert.ok(
    stdout.includes(line),
    `expected the full 52-char line echoed intact: ${JSON.stringify(stdout)}`,
  );
  assert.equal(code, 0);
});

// Regression pin: the CLI ignores stdin entirely today, so EOF is already a
// no-op — this test PASSes before and after the wiring and must keep passing.
// millis-counter prints one line per simulated second, so --duration 3
// yields 2-3 lines; the threshold is deliberately conservative.
test("e2e: stdin EOF does not stop or shorten a bounded run", async () => {
  compileSketch("examples/millis-counter.ino");
  const child = spawn(process.execPath, [cliPath, "run", "examples/millis-counter.ino", "--duration", "3"]);
  child.stdin!.end(); // immediate EOF — must not affect the run
  let stdout = "";
  child.stdout!.setEncoding("utf8");
  child.stdout!.on("data", (chunk) => {
    stdout += chunk;
  });
  const code = await new Promise<number | null>((resolve) => child.on("close", resolve));
  const numeric = stdout
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => /^\d+$/.test(l));
  assert.ok(numeric.length >= 2, `expected millis lines despite stdin EOF: ${JSON.stringify(stdout)}`);
  assert.equal(code, 0);
});

test("e2e: typed input arrives during a --realtime run", async () => {
  compileSketch("examples/serial-echo.ino");
  const child = spawn(process.execPath, [cliPath, "run", "examples/serial-echo.ino", "--duration", "2", "--realtime"]);
  let stdout = "";
  child.stdout!.setEncoding("utf8");
  child.stdout!.on("data", (chunk) => {
    stdout += chunk;
  });
  child.stdin!.write("rt\n");
  child.stdin!.end();
  const code = await new Promise<number | null>((resolve) => child.on("close", resolve));
  assert.ok(
    stdout.includes("rt"),
    `expected echoed "rt" in the realtime run: ${JSON.stringify(stdout)}`,
  );
  assert.equal(code, 0);
});

// The > prompt is a terminal-only affordance: it sits where the user types
// (the kernel echoes their line onto it) and is redrawn after each line's
// response. Piped stdin must stay byte-for-byte identical to running without
// stdin — no prompt, no marker, just the echo. The TTY prompt itself can't be
// e2e-tested here (Node's test runner has no ptty); it's verified by hand.
test("e2e: piped input gets no prompt — output byte-for-byte unchanged", async () => {
  compileSketch("examples/serial-echo.ino"); // warm the hex cache
  const child = spawn(process.execPath, [cliPath, "run", "examples/serial-echo.ino", "--duration", "5"]);
  let stdout = "";
  child.stdout!.setEncoding("utf8");
  child.stdout!.on("data", (chunk) => {
    stdout += chunk;
  });
  child.stdin!.write("hello\n");
  child.stdin!.end();
  const code = await new Promise<number | null>((resolve) => child.on("close", resolve));
  // The sketch's println() emits CRLF (Arduino core convention), so the exact
  // byte sequence is "hello\r\n" — no "> " prompt anywhere.
  assert.equal(
    stdout,
    "hello\r\n",
    `expected exactly the echo, no prompt: ${JSON.stringify(stdout)}`,
  );
  assert.equal(code, 0);
});

// EEPROM persistence: the boot-counter fixture increments EEPROM address 0
// each run and prints the count. Run 1 (blank EEPROM) prints "boot 1" and
// creates the state file; run 2 must print "boot 2" — the write survived
// across invocations, like real non-volatile hardware.
test("e2e: EEPROM writes persist across two runs of the same sketch", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ardusim-e2e-eeprom-"));
  const sketch = join(dir, "boot-counter.ino");
  writeFileSync(sketch, readFileSync("test/fixtures/eeprom-boot-counter.ino"));
  compileSketch(sketch); // warm the hex cache
  try {
    const first = await runCli(["run", sketch, "--duration", "1"]);
    assert.ok(first.stdout.includes("boot 1"), `run 1: ${JSON.stringify(first.stdout)}`);
    assert.ok(
      existsSync(join(dir, "boot-counter.eeprom")),
      "run 1 must create the state file"
    );

    const second = await runCli(["run", sketch, "--duration", "1"]);
    assert.ok(second.stdout.includes("boot 2"), `run 2: ${JSON.stringify(second.stdout)}`);
    assert.equal(second.code, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("e2e: --fresh-eeprom starts blank and leaves no file behind", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ardusim-e2e-fresh-"));
  const sketch = join(dir, "boot-counter.ino");
  writeFileSync(sketch, readFileSync("test/fixtures/eeprom-boot-counter.ino"));
  compileSketch(sketch); // warm the hex cache
  try {
    const res = await runCli(["run", sketch, "--duration", "1", "--fresh-eeprom"]);
    assert.ok(res.stdout.includes("boot 1"), `fresh run: ${JSON.stringify(res.stdout)}`);
    assert.equal(res.code, 0);
    assert.ok(
      !existsSync(join(dir, "boot-counter.eeprom")),
      "--fresh-eeprom must not save anything"
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// The other half of --fresh-eeprom: "no file created, no file overwritten."
// A non-blank state file (byte 0 = 41, the rest 0xff — the same construction
// test/chip.test.ts uses) must survive the run untouched: the sketch starts
// blank ("boot 1", not 42) and the file's bytes are unchanged.
test("e2e: --fresh-eeprom does not touch an existing state file", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ardusim-e2e-fresh-keep-"));
  const sketch = join(dir, "boot-counter.ino");
  writeFileSync(sketch, readFileSync("test/fixtures/eeprom-boot-counter.ino"));
  const statePath = join(dir, "boot-counter.eeprom");
  const image = new Uint8Array(EEPROM_BYTES).fill(0xff);
  image[0] = 41;
  writeFileSync(statePath, image);
  compileSketch(sketch); // warm the hex cache
  try {
    const res = await runCli(["run", sketch, "--duration", "1", "--fresh-eeprom"]);
    assert.ok(res.stdout.includes("boot 1"), `fresh run: ${JSON.stringify(res.stdout)}`);
    assert.equal(res.code, 0);
    const after = readFileSync(statePath);
    assert.ok(
      after.equals(Buffer.from(image)),
      "--fresh-eeprom must leave the existing state file byte-identical"
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// Invisibility rule: a sketch that never touches EEPROM must leave no
// .eeprom file beside it — the feature stays invisible until used.
test("e2e: running an EEPROM-free sketch creates no state file", async () => {
  compileSketch("examples/blink.ino"); // warm the hex cache
  const res = await runCli(["run", "examples/blink.ino", "--duration", "1"]);
  assert.equal(res.code, 0);
  assert.ok(
    !existsSync("examples/blink.eeprom"),
    "blink must not leave an EEPROM state file behind"
  );
});

// Ctrl-C mid-run: the save slot sits on the exit path both --duration and
// SIGINT converge on, so state written in setup() (milliseconds into the
// run) is saved on interrupt. Mirrors the existing SIGINT test's kill/guard
// pattern.
test("e2e: Ctrl-C saves EEPROM state", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ardusim-e2e-sigint-"));
  const sketch = join(dir, "boot-counter.ino");
  writeFileSync(sketch, readFileSync("test/fixtures/eeprom-boot-counter.ino"));
  compileSketch(sketch); // warm the hex cache
  const statePath = join(dir, "boot-counter.eeprom");
  const child = spawn(process.execPath, [cliPath, "run", sketch]);
  let stdout = "";
  child.stdout!.setEncoding("utf8");
  child.stdout!.on("data", (chunk) => {
    stdout += chunk;
  });
  const closed = new Promise<number | null>((resolve) => child.on("close", resolve));
  const killer = setTimeout(() => child.kill("SIGINT"), 300);
  let guardId: NodeJS.Timeout | undefined;
  const guard = new Promise<never>((_, reject) => {
    guardId = setTimeout(() => reject(new Error("CLI did not exit within 2 s of SIGINT")), 2000);
  });
  try {
    const code = await Promise.race([closed, guard]);
    assert.equal(code, 0, "SIGINT must still exit 0");
    assert.ok(stdout.includes("boot 1"), `SIGINT run: ${JSON.stringify(stdout)}`);
    assert.ok(existsSync(statePath), "SIGINT must save EEPROM state");
  } finally {
    clearTimeout(killer);
    clearTimeout(guardId);
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGKILL");
    }
    rmSync(dir, { recursive: true, force: true });
  }
});

// Every run opens with its footprint on stderr: flash and RAM the sketch
// occupies on the ATmega328P. First on stderr (before any trace lines), and
// stdout stays the sketch's own output only.
test("e2e: run prints the flash/ram usage banner at startup", async () => {
  compileSketch("examples/blink.ino"); // warm the hex cache
  const res = await runCli(["run", "examples/blink.ino", "--duration", "1"]);
  assert.equal(res.code, 0);
  assert.ok(
    res.stderr.startsWith("flash: "),
    `banner must be the first thing on stderr, got: ${JSON.stringify(res.stderr)}`
  );
  assert.match(
    res.stderr,
    /flash: \d+\/32768 bytes \(\d+%\), ram: \d+\/2048 bytes \(\d+%\)/
  );
});

// Right under the banner comes the sections breakdown: the ELF sections
// that occupy the chip, with the flash/sram each lives in. The banner still
// leads; stdout stays the sketch's own output only.
test("e2e: run prints the sections breakdown after the banner", async () => {
  compileSketch("examples/blink.ino"); // warm the hex cache
  const res = await runCli(["run", "examples/blink.ino", "--duration", "1"]);
  assert.equal(res.code, 0);
  assert.ok(
    res.stderr.includes("sections loaded into the chip:"),
    `sections header missing, got: ${JSON.stringify(res.stderr)}`
  );
  // ".text" and "sram" appear only in the sections block, not the banner.
  assert.ok(res.stderr.includes(".text"), "sections should list .text");
  assert.ok(res.stderr.includes("sram"), "sections should label sram sections");
  // The usage banner still comes first.
  assert.ok(
    res.stderr.startsWith("flash: "),
    `banner must still lead, got: ${JSON.stringify(res.stderr)}`
  );
  assert.ok(
    res.stderr.indexOf("sections loaded") > res.stderr.indexOf("flash:"),
    "sections should come after the banner"
  );
});

// The chart sits under the banner and table, and its numbers must reconcile
// with the banner's: used bytes + free bytes = the chip total, for both
// spaces. The bar itself is 40 cells.
test("e2e: run prints the utilization chart under the sections table", async () => {
  compileSketch("examples/blink.ino"); // warm the hex cache
  const res = await runCli(["run", "examples/blink.ino", "--duration", "1"]);
  assert.equal(res.code, 0);
  const flashBar = res.stderr.match(/^flash \|(.{40})\| +(\d+) free$/m);
  assert.ok(flashBar, `flash chart line missing, got: ${JSON.stringify(res.stderr)}`);
  const flashBanner = res.stderr.match(/flash: (\d+)\/32768 bytes/);
  assert.ok(flashBanner, "flash banner line missing");
  assert.equal(Number(flashBanner[1]) + Number(flashBar[2]), 32768);
  const sramBar = res.stderr.match(/^sram  \|(.{40})\| +(\d+) free$/m);
  assert.ok(sramBar, "sram chart line missing");
  const ramBanner = res.stderr.match(/ram: (\d+)\/2048 bytes/);
  assert.ok(ramBanner, "ram banner line missing");
  assert.equal(Number(ramBanner[1]) + Number(sramBar[2]), 2048);
  // Chart comes after the sections table.
  assert.ok(res.stderr.indexOf("sections loaded") < res.stderr.indexOf("flash |"));
});

test("e2e: compile for mega2560 prints the hex path", async () => {
  const res = await runCli(["compile", "examples/blink.ino", "--chip", "mega2560"]);
  assert.match(res.stdout.trim(), /sketch\.hex$/);
  assert.equal(res.code, 0, `stderr: ${res.stderr}`);
});

test("e2e: run blink on mega2560 traces pin 13 and shows mega sizing", async () => {
  compileSketch("examples/blink.ino", "mega2560"); // warm the hex cache
  const res = await runCli([
    "run",
    "examples/blink.ino",
    "--chip",
    "mega2560",
    "--duration",
    "2",
    "--pins",
    "13",
  ]);
  assert.equal(res.code, 0, `stderr: ${res.stderr}`);
  assert.ok(res.stderr.includes("/262144"), `expected /262144 in banner:\n${res.stderr}`);
  assert.ok(res.stderr.includes("/8192"), `expected /8192 in banner:\n${res.stderr}`);
});
