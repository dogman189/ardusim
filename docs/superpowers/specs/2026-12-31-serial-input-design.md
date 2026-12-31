# Design: live serial input for `ardusim run`

**Status:** Draft — awaiting partner approval (2026-12-31)

## Intent & why

The serial monitor is output-only today: the sketch writes to `Serial`, the CLI
shows it on stdout (`src/cli.ts`, `src/chip.ts`). The user wants to *type into*
a running sketch — like the Arduino IDE's serial monitor — so the sketch can
read what they typed via `Serial.read()` / `Serial.available()`.

Decisions made by the partner in conversation, 2026-12-31:

- **Live typing at the terminal** (not piped-only).
- **Enter sends the whole line** (line-based, not character streaming).

## Goals

1. While `ardusim run` executes, text typed at the terminal reaches the sketch's
   Serial input.
2. Enter sends the line; the terminal stays in its normal cooked mode (typing is
   echoed by the terminal, Ctrl-C still stops the run, Ctrl-D is still EOF).
3. Input travels the emulated ATmega328P's **real USART0 receive path** —
   avr8js `AVRUSART.writeByte()` → RXC interrupt → the vendored core's
   `_rx_complete_irq` ring buffer → `Serial.read()`. No API shim: this project's
   silicon-fidelity philosophy applies to input exactly as it does to output.
4. Piped stdin works identically (`echo hi | ardusim run …` / `< input.txt`),
   which also makes the feature scriptable and e2e-testable.
5. Bytes arrive paced at the sketch's configured baud rate, one character at a
   time, like real UART hardware — no overrun/dropped bytes from fast feeding.

## Non-goals

- No raw-mode / character-by-character streaming (partner chose Enter-sends-line).
- No changes to the output path (Serial → stdout stays as-is).
- No new CLI flags — input activates automatically whenever stdin carries data.
- No routing beyond `Serial` (USART0); no multi-serial, no baud-rate negotiation
  from the host side (the sketch's `Serial.begin()` sets the rate, as on hardware).

## Constraints

- avr8js `AVRUSART.writeByte()` is the only receive entry point. It **refuses**
  (returns `false`) while `rxBusy` or while RX is disabled — the chip must
  respect that and pace its own deliveries.
- The emulated USART has no RX buffer beyond one byte: feeding a whole typed
  line synchronously would drop bytes. Delivery must be gated on USART
  readiness, which the engine paces at `cyclesPerChar` (the baud rate).
- The run loop's Ctrl-C contract (notice within ~one chunk, flush, exit 0) must
  not change.
- stdin arrives as `Buffer`s; cooked-mode TTY delivers whole lines ending in
  `\n` (the terminal maps CR→LF), so no line-ending normalization is needed.

## Approach (partner picked: interactive typing, Enter sends the line)

**Chip-owned input queue, paced inside the run loop.**

- `Chip.writeSerialInput(data: Uint8Array): void` — enqueues raw bytes into a
  FIFO; never blocks, never drops. Raw bytes (not strings) so UTF-8 passes
  through exactly as a real serial wire would carry it.
- Inside `runForSimulatedMs`'s cycle loop: when the queue is non-empty **and**
  `usart.rxEnable && !usart.rxBusy`, dequeue one byte and call
  `usart.writeByte(byte)`. The engine schedules that byte's arrival after
  `cyclesPerChar` and `rxBusy` gates the next one — delivery is paced at the
  configured baud rate automatically. Empty-queue cost per cycle is one length
  check; the hot loop stays hot.
- Bytes typed **before `Serial.begin()`** stay queued until the sketch enables
  RX, then flow in. (On silicon they'd be lost; queueing is a deliberate
  friendliness for pipes/tests that write instantly. Noted in help.)
- CLI: attach a `process.stdin` data listener at the top of `runSketch` and pass
  each chunk straight to `chip.writeSerialInput`. One code path covers TTY
  (cooked mode, terminal echoes) and pipes. No raw mode, no echo handling, no
  SIGINT changes.
- New example `examples/serial-echo.ino`: echoes received characters back
  (newlines echo as newlines), so the round trip is visible and testable.
- Help text and README each gain one line: while running, typed (or piped) text
  goes to the sketch's Serial input.

**Alternatives considered and rejected:**

- *Piped-only input* — simpler and deterministic, but not "typing"; partner
  chose interactive.
- *Raw-mode character streaming* — closest to a passthrough monitor, but needs
  manual echo and Ctrl-C handling that fights the existing stop contract;
  partner chose line-based.
- *CLI-owned queue with explicit per-byte sim-time waits* — couples the CLI to
  chip internals and distorts the chunk loop; the chip-owned queue keeps the
  CLI thin and the pacing inside the engine where the clock lives.

## Testing

- **Chip unit test** (pattern of `test/chip.test.ts`): load the serial-echo hex,
  `writeSerialInput` a line, run a bounded window of simulated ms, assert the
  echoed bytes come back through `onSerialData`.
- **E2E test** (pattern of `test/cli-e2e.test.ts`): spawn the built CLI with
  `--duration`, write a line to the child's stdin, assert stdout contains the
  echo and exit code is 0.
- Existing tests must keep passing — with stdin empty/closed, behavior is
  byte-for-byte today's behavior.

## Left to the builder

- Exact FIFO representation inside the chip (bytes + offset, or equivalent) and
  where the feed check sits in the cycle loop; keep it cheap when empty.
- Queue size: unbounded in v1 (interactive input is human-scale; the core's own
  64-byte ring buffer provides realistic backpressure once RX is on). Revisit if
  someone pipes a firehose into a sketch that never reads. Note: the chosen
  representation (compact-on-append) copies the unconsumed tail per append, so
  copy cost grows quadratically with piped volume — a circular buffer (head/tail
  indices) makes append O(1) amortized and is the natural revisit shape, with a
  cap and a drop notice rather than silent growth.
- Whether to detach the stdin listener before exit (process.exit reclaims it
  anyway); remove the listener for cleanliness if trivial.