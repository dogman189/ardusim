# Live Serial Input Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the serial monitor bidirectional — while `ardusim run` executes, text typed at the terminal (or piped to stdin) reaches the sketch's `Serial.read()` through the emulated ATmega328P's real USART0 receive path, arriving paced at the sketch's baud rate.

**Architecture:** The chip owns a FIFO of pending input bytes; `runForSimulatedMs()` feeds one byte at a time into avr8js `AVRUSART.writeByte()` only while the emulated UART can accept it (`rxEnable && !rxBusy`), so the engine's own clock events pace arrival at the configured baud rate. The CLI attaches a `process.stdin` data listener in `runSketch` and passes raw `Buffer` chunks through untouched — one code path covers interactive TTY (cooked mode; Enter sends the line) and pipes.

**Tech Stack:** TypeScript (ESM, NodeNext, strict), Node ≥ 26, avr8js 0.21.2, avr-gcc against the vendored Arduino core; tests run from `dist/` via `node --test`.

**Spec:** `docs/superpowers/specs/2026-12-31-serial-input-design.md`

## Global Constraints

- Node ≥ 26; TypeScript strict, ESM NodeNext; `npm run build` = tsc (src → dist); `npm test` = build + `node --test test/`.
- tsconfig compiles only `src/` — test files are plain TS executed directly by Node; they import built code from `../dist/*.js`.
- Silicon fidelity: input must travel the real avr8js USART receive path (`writeByte` → RXC interrupt → vendored core's `_rx_complete_irq` ring buffer → `Serial.read()`). No API shims, no shortcuts around `AVRUSART`.
- No new CLI flags. Output paths (Serial → stdout, pin trace → stderr) unchanged; with empty or closed stdin, behavior must be byte-for-byte today's behavior.
- The Ctrl-C contract must not change: notice within ~one chunk, flush pending serial, exit 0.
- Input is bytes, not strings: the new API takes `Uint8Array`; the CLI passes `Buffer` chunks through without decoding (raw bytes on the wire; UTF-8 preserved as-is).
- Commit messages: short imperative, matching repo history (e.g. "add README, LICENSE, packaging polish").

## Review Focus

The input classes most likely to bite a user, and the test that pins each:

1. **Input arriving before `Serial.begin()`** — a pipe writes instantly while the sketch's `setup()` hasn't enabled RX yet. Expected: bytes wait in the FIFO and flow in once the sketch listens — none dropped. → Task 1's chip test queues input before running.
2. **A long line piped at full speed** — a 52-char line typed instantly must arrive intact; the emulated UART has no buffer deeper than one byte, so the feeder must pace deliveries. → Task 2's e2e long-line test asserts the full echo.
3. **Empty or closed stdin** (`</dev/null`, nothing typed) — EOF must not stop or shorten any run; bounded runs exit 0, unbounded runs wait for Ctrl-C, exactly as today. → Task 2's e2e EOF pin + the existing e2e suite staying green.
4. **Ctrl-C mid-run** — must still flush pending serial and exit 0, with or without pending input. → Existing SIGINT e2e test (no new test; the suite must stay green).
5. **`--realtime` while typing** — the scenario a human actually types into: simulation paced to wall clock, stdin events must still be delivered on the loop's yields and echo. → Task 2's e2e realtime test.

Note (no test): non-ASCII input passes through as raw bytes by construction (nothing in the new path decodes). The pre-existing output-side one-byte-per-char model (`String.fromCharCode`) may render such echoes as mojibake on stdout — pre-existing, out of scope.

---

### Task 1: Chip serial-input FIFO (example sketch + unit test)

**Files:**
- Create: `examples/serial-echo.ino`
- Modify: `src/chip.ts`
- Test: `test/chip.test.ts` (append)

**Interfaces:**
- Consumes: avr8js `AVRUSART` public API (all present in 0.21.2): `writeByte(value: number, immediate?: boolean): boolean | undefined`, `get rxBusy(): boolean`, `get rxEnable(): boolean`.
- Produces: `Chip.writeSerialInput(data: Uint8Array): void` — enqueues raw bytes into a chip-owned FIFO; never blocks, never drops. `runForSimulatedMs()` delivers bytes one at a time, paced at the sketch's baud rate, starting when the sketch enables RX.

- [ ] **Step 1: Create `examples/serial-echo.ino`** — exact content:

```cpp
// Echo every byte received on Serial back out — type at the terminal and
// hit Enter to see the round trip:
//   ardusim run examples/serial-echo.ino
void setup() {
  Serial.begin(9600);
}

void loop() {
  while (Serial.available() > 0) {
    char c = Serial.read();
    if (c == '\r') {
      continue; // cooked terminals map CR to LF; pipes may carry both
    }
    if (c == '\n') {
      Serial.println();
    } else {
      Serial.write(c);
    }
  }
}
```

- [ ] **Step 2: Write the failing test** — append to `test/chip.test.ts` (follows the file's existing `compileSketch` + `createChip` pattern; all needed imports are already at the top of the file):

```ts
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
```

- [ ] **Step 3: Run the test to verify it fails**

Run: `npm run build && node --test test/chip.test.ts`
Expected: the new test FAILS — `chip.writeSerialInput is not a function`; the file's existing keystone test still PASSes.

- [ ] **Step 4: Implement the FIFO and paced delivery in `src/chip.ts`**

Add to the `Chip` interface, with a doc comment in the style of the neighboring members:

```ts
writeSerialInput(data: Uint8Array): void; // host->chip serial bytes
```

In `ChipImpl`:

- Private FIFO state. Suggested representation: `pendingInput: Uint8Array | null` plus `pendingOffset: number`; compaction of the unconsumed tail happens on append. **Copy incoming bytes into the chip's own buffer — never retain the caller's array** (stdin chunks are libuv-owned and may be reused). Unbounded in v1 (spec decision: `docs/superpowers/specs/2026-12-31-serial-input-design.md`, "Left to the builder").
- `writeSerialInput(data)`: no-op when `data.length === 0`; otherwise append. Never blocks, never drops.
- In the `runForSimulatedMs` cycle loop, call a private `pumpSerialInput()` after `this.cpu.tick()`. Idle cost per cycle must be a single branch — no allocation while the FIFO is empty:

```ts
while (this.cpu.cycles < targetCycles) {
  avrInstruction(this.cpu);
  this.cpu.tick();
  this.pumpSerialInput(); // no-op while the FIFO is empty
}
```

- `pumpSerialInput()`: return if the FIFO is empty; return if `!this.usart.rxEnable || this.usart.rxBusy` (the byte stays queued — this is what makes pre-`Serial.begin()` input survive, and what paces delivery: avr8js sets `rxBusy` until the byte has been shifted in at the current baud rate); otherwise dequeue one byte and call `this.usart.writeByte(byte)` (ignore the return value — it is only called when the UART can accept).

- [ ] **Step 5: Run the tests to verify they pass**

Run: `npm run build && node --test test/chip.test.ts`
Expected: both tests PASS.

- [ ] **Step 6: Commit**

```bash
git add examples/serial-echo.ino src/chip.ts test/chip.test.ts
git commit -m "chip: serial input FIFO paced through the real USART0 rx path"
```

---

### Task 2: CLI wiring — stdin to the sketch (e2e tests, help text, README)

**Files:**
- Modify: `src/cli.ts`
- Test: `test/cli-e2e.test.ts` (append)
- Modify: `README.md`

**Interfaces:**
- Consumes: `Chip.writeSerialInput(data: Uint8Array): void` from Task 1.
- Produces: nothing new for other code — user-facing behavior only: while `ardusim run` executes, stdin bytes (TTY or pipe) reach the sketch's Serial input.

- [ ] **Step 1: Write the e2e tests** — append to `test/cli-e2e.test.ts` (follows the file's spawn pattern; pre-compile in-process to warm the hex cache so the spawned CLI doesn't race avr-gcc):

```ts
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
```

- [ ] **Step 2: Run the tests to verify the new ones fail**

Run: `npm run build && node --test test/cli-e2e.test.ts`
Expected: the echo round-trip, long-line, and realtime tests FAIL (stdout has no echo — the CLI ignores stdin today). The EOF pin and all pre-existing tests PASS.

- [ ] **Step 3: Wire stdin in `runSketch` (`src/cli.ts`)** — immediately after the `chip.onPinChange(...)` registration, before the run loop:

```ts
const onStdinData = (chunk: Buffer): void => {
  chip.writeSerialInput(chunk);
};
process.stdin.on("data", onStdinData);
```

- Do **not** `setEncoding` — chunks stay raw `Buffer`s (which are `Uint8Array`s); nothing in the path decodes.
- Data written to the pipe before the listener attaches waits in the OS pipe buffer — nothing is lost (and `compileSketch` is a cache hit by this point).
- Attach nothing in the `compile` or `help` paths.
- After the run loop ends (before the final serial flush): `process.stdin.removeListener("data", onStdinData);`.
- Do not touch SIGINT handling, the chunk loop, flush logic, or `parseArgs`.

- [ ] **Step 4: Update the help text (`printHelp` in `src/cli.ts`)** — after the line "Serial output goes to stdout; pin traces go to stderr.", add exactly:

```
While running, text you type (or pipe to stdin) is fed to the sketch's
Serial input at its baud rate; Enter sends the line. Bytes typed before
Serial.begin() arrive once the sketch listens.
```

- [ ] **Step 5: Update `README.md`** — two edits:

1. New subsection after the `--realtime` bullet paragraph, before "Compile errors print avr-gcc's output verbatim…":

````markdown
**Typing into a running sketch.** While `ardusim run` executes, text typed at
the terminal — or piped to stdin — is fed to the sketch's Serial input at the
sketch's baud rate. Enter sends the line; read it with `Serial.read()` /
`Serial.available()`. Bytes typed before `Serial.begin()` arrive once the
sketch starts listening.

```sh
ardusim run examples/serial-echo.ino        # type, hit Enter, watch the echo
printf 'hello\n' | ardusim run examples/serial-echo.ino --duration 2
```
````

2. Examples table: add a row after the `adc-read.ino` row:

```markdown
| `examples/serial-echo.ino` | type into a running sketch — stdin reaches `Serial.read()` |
```

- [ ] **Step 6: Run the full suite**

Run: `npm test`
Expected: build clean; ALL tests pass (4 new e2e tests + the pre-existing suite, including the SIGINT and realtime pins).

- [ ] **Step 7: Commit**

```bash
git add src/cli.ts test/cli-e2e.test.ts README.md
git commit -m "cli: feed typed stdin to the sketch's serial input while running"
```