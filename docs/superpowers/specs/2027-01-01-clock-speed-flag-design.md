# Clock speed flag (`--clock`)

## Intent
Allow running/compiling a sketch at a configured CPU clock speed instead of the hardcoded 16 MHz, while keeping 16 MHz the default so existing behavior is unchanged.

## Goals
- Add a `--clock <mhz>` option for `run` and `compile` (default: `16`).
- Make simulated timing and compiled timing use the same clock value.
- Preserve current behavior when the flag is omitted.

## Non-goals
- No per-board automatic clock selection.
- No support for non-numeric/unit-suffix formats beyond a numeric MHz value.
- No change to pin/interrupt/memory models.

## Constraints
- Simulated time is derived from CPU cycles (`cycles / clockHz`); peripherals (USART/SPI/TWI/watchdog clock) are constructed with the clock Hz.
- Compiled Arduino timing depends on `F_CPU`; `F_CPU` and the simulated clock must match or `delay`/`millis`/serial baud drift relative to simulated time.

## Approach (chosen)
Single `--clock <mhz>` value threaded through both compile and simulation.

- **CLI (`src/cli.ts`)**: parse `--clock <mhz>` (positive, finite number) into `ParsedArgs.clockMhz` defaulting to `16`; accept for `run` and `compile`; update help text to show the flag and default.
- **Compile (`src/compile.ts`)**: `compileSketch(sketchPath, chip, clockMhz=16)` computes `F_CPU = <clockMhz*1_000_000>L` and includes it in `flagsFor`/cache-key payload so builds invalidate when clock changes.
- **Simulation (`src/chip.ts`, `src/chipMega.ts`)**: `ChipOptions.clockHz` (default `16_000_000`); constructors store `clockHz`/`cyclesPerMs` instance values and pass `clockHz` to `AVRUSART`/`AVRSPI`/`AVRTWI`/`AVRClock`; timing uses instance `cyclesPerMs`. `createChip` forwards the option.
- **Docs (`README.md`)**: document `--clock <mhz>` (default 16).
- **Tests**: extend arg-parsing tests for `--clock` default/validation/pass-through; add a simulation test proving a non-16MHz clock changes simulated-time rate (same cycle count -> different ms) and/or a compile flag wiring test as fits existing test style.

Trade-off: MHz-only input keeps the interface simple and matches how board clocks are discussed; raw-Hz can be added later without breaking this form.

## Builder notes
- Keep default exactly 16 MHz.
- Validate before use (`clockMhz > 0`, finite). Reject missing/negative/zero/non-numeric values with a clear CLI error.
- Ensure both Uno and Mega paths honor the option.
