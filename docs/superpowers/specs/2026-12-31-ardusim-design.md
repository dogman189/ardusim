# Design: ardusim — offline Arduino microcontroller simulator (core only)

**Status:** Approved by the human partner in conversation, 2026-12-31 ("go for it" after the design handoff).

## Intent & why

An offline simulator that makes Arduino sketches behave as if running on a physical Arduino Uno (ATmega328P). Not an API lookalike: sketches are compiled to real AVR machine code and executed on a cycle-accurate emulated chip with real peripherals (timers, UART, interrupts, PWM, ADC). Scope is the microcontroller core: no visual board, no circuit/component editor. The user points a sketch at the tool and observes physical-like behavior (serial output, pin states).

## Goals

1. `ardusim run sketch.ino` compiles and simulates; the user sees Serial output in the terminal and can observe pin behavior.
2. Real compiled AVR machine code (avr-gcc output) running on an emulated ATmega328P via avr8js (MIT-licensed npm package).
3. Chip-faithful time model: `millis()`/`micros()`/`delay()` reflect simulated chip cycles, not wall-clock time; the simulation runs as fast as the host allows by default.
4. Working peripherals: GPIO (digitalRead/digitalWrite), timers (millis/delay, PWM via analogWrite), UART (Serial), interrupts (external/pin-change, timer), ADC (analogRead).
5. Fully offline at runtime: after a one-time `brew install avr-gcc` (osx-cross tap) and one-time vendoring of the Arduino core into the repo, no network needed.
6. Minimal observation interface: serial monitor to stdout; pin-state display (terminal); programmatic hooks (LED/button-style) so tests and users can interact with pins.

## Non-goals

- No GUI, no circuit editor, no board visualization (user explicitly scoped this out).
- No board-level peripheral models in v1 (HD44780 LCD, servo, I2C/SPI sensor chips) — core peripherals only.
- No flashing to real hardware (no avrdude path), no USB serial passthrough.
- No Arduino library manager; v1 supports the bundled Arduino core plus a small number of vendored libraries if needed.
- Not cycle-exact against silicon at the electrical level (no analog signal modeling beyond ADC register behavior).

## Anti-goals (a failure even if it "works")

- A shim/interpreter that approximates the Arduino API without running real machine code.
- Runtime network dependency.
- A timing model where `delay()`/`millis()` are wall-clock-based rather than chip-cycle-based.

## Constraints

- Platform: macOS Apple Silicon. Node v26.15.0 present; npm present; Homebrew present. avr-gcc NOT installed at design time → setup step: `brew tap osx-cross/avr && brew install avr-gcc` (native arm64 bottles exist; avr-libc is bundled with the formula).
- avr8js: npm package, MIT, v0.21.2 (Dec 2026). Implements the AVR8 CPU plus register-level peripheral building blocks (ports with `portXConfig` helpers, timers, USART, ADC, interrupts, SPI/TWI, watchdog). It does NOT assemble them into a chip — ardusim hand-assembles the ATmega328P (builder-check ruling, 2026-12-31). Requires pre-compiled firmware (Intel HEX) plus host-side glue. Runs in Node.
- Arduino core: vendor ArduinoCore-avr (`cores/arduino`: wiring.c/h, hooks.c, WCharacter for Serial, etc.) into the repo; compile sketches against it with avr-gcc. (Arduino core is LGPL-2.1 — vendoring is fine; include a NOTICE.)
- `.ino` files need Arduino-style preprocessing (inject `#include <Arduino.h>`, auto-generate function prototypes). v1 implements a minimal transformer; sketches must be single-file `.ino` (plus optionally `.h`/`.cpp` files in the same directory compiled alongside).

## Approach (user picked this one)

Build on avr8js + a small Node/TypeScript CLI.

- Alternative considered 1: simavr (C, GPL, active) + a C/Python harness — more mature board-level peripheral models, but heavier setup, awkward bindings (its Python wrapper has been dormant since 2020), more work for the same core-level fidelity.
- Alternative considered 2: build our own AVR core from scratch — full control, but months of work to reach physical fidelity.
- avr8js chosen because: it is Wokwi's battle-tested engine components, MIT, actively maintained, TypeScript/Node (matches the machine), and its "CPU+peripherals, bring your own glue" split is exactly the core-only scope.

## How it gets made (decisions)

- Repo: `/Volumes/SSD/projects/ardusim`. Node + TypeScript, npm package with an `ardusim` bin.
- Commands:
  - `ardusim run <sketch.ino>` — compile (cache the .hex by content hash), then simulate; stream Serial to stdout; print pin-state changes. Flags: `--duration <sec>` (bounded run in simulated time), `--pins <list>` (which pins to trace), `--realtime` (throttle to wall clock). Default: run until the user stops it (Ctrl-C) or `--duration` is given, because Arduino `loop()` is infinite.
  - `ardusim compile <sketch.ino>` — compile only, emit .hex.
  - Programmatic API exported for tests/embedding. No REPL in v1.
- Compile path: `avr-gcc -mmcu=atmega328p` against the vendored core + avr-libc; minimal `.ino` preprocessor; link; objcopy to Intel HEX. Compiler errors surface verbatim.
- Simulation path: `chip.ts` hand-assembles the ATmega328P from avr8js building blocks (CPU + ports A–D, timers 0/1/2, USART0, ADC, INT0/1, PCINT, SPI, TWI, watchdog at datasheet I/O addresses); 16 MHz; pin map D0–D7=PortD, D8–D13=PortB, A0–A7=PortC/ADC; UART→stdout; `--pins` traces transitions with simulated timestamps; `setPin(pin, level)` API for driving inputs in tests; `peek(addr)` for register assertions.
- Time: the avr8js cycle counter drives millis/micros (the core's wiring.c uses Timer0 overflow interrupts — the real hardware path).
- Testing, in gating order: millis-counter (proves Timer0 timing path) → blink (GPIO) → serial-echo (UART) → pwm-fade (Timer1) → button-interrupt (INT pins) → adc-read. Plus toolchain smoke tests. The millis test is the keystone: if the Timer0-overflow path fails after correct wiring, the engine choice reopens (simavr fallback) — stop and ask the human partner; do not fake timing.
- Setup/docs: README with one-time setup (brew avr-gcc; npm install) and usage; vendored core with NOTICE; project license MIT.

## Left to the builder

- Exact avr8js API surface for firmware loading + pin/UART glue (read its docs/source).
- `.ino` preprocessor details (how faithful; prototype-generation edge cases).
- Pin-mapping table implementation.
- CLI argument parsing choices, build tooling, npm package layout.
- Test-harness details for asserting on serial/pin traces.
