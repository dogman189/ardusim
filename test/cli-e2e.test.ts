import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { compileSketch } from "../dist/compile.js";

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
