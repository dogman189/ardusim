# ardusim

**Real Arduino machine code on an emulated ATmega328P or ATmega2560 — behaves like a physical board.**

ardusim compiles your `.ino` sketches to actual AVR machine code with avr-gcc
(the compiler the Arduino toolchain itself uses, against a vendored copy of
ArduinoCore-avr) and runs them on a hand-assembled, cycle-accurate AVR built
from [avr8js](https://github.com/wokwi/avr8js) engine blocks at 16 MHz by default (configurable with `--clock`).
Supported targets: **ATmega328P** (Arduino Uno, default) and **ATmega2560**
(Arduino Mega 2560, `--chip mega2560`). Interrupts, UART, timers, ADC,
EEPROM — all real silicon behavior, not API shims. `millis()` and `delay()`
are driven by simulated chip cycles, never the wall clock: a sketch sees the
timing of a physical board.

No GUI, no circuit editor — a CLI that runs sketches and shows you Serial
output and pin states.

## Install (Linux & macOS)

Requirements: Node.js >= 26, and the AVR toolchain (`avr-gcc`, `avr-g++`, `avr-objcopy`, `avr-size`).

```sh
curl -fsSL https://raw.githubusercontent.com/dogman189/ardusim/2026-12-31-ardusim/install.sh | bash
```

The installer puts `ardusim` in `~/.local/bin` and the install in `~/.ardusim` (override with `ARDUSIM_BIN_DIR` / `ARDUSIM_HOME`). Re-run it to update, or:

```sh
ardusim update
ardusim uninstall
# or without the CLI on PATH:
curl -fsSL https://raw.githubusercontent.com/dogman189/ardusim/2026-12-31-ardusim/install.sh | bash -s -- update
curl -fsSL https://raw.githubusercontent.com/dogman189/ardusim/2026-12-31-ardusim/install.sh | bash -s -- uninstall
```

If the AVR toolchain is missing, the installer attempts to install it automatically (Homebrew on macOS; apt/dnf/pacman on Linux, via `sudo` when needed). If automatic install isn't possible, it prints the exact command and exits with a clear message.

<details>
<summary>Manual setup (from a clone)</summary>

```sh
# macOS (Homebrew)
brew tap osx-cross/avr
brew trust osx-cross/avr    # Homebrew refuses formulas from untrusted taps
brew install avr-gcc

# Debian/Ubuntu
sudo apt-get install gcc-avr avr-libc binutils-avr

# then, inside the repo
npm install
npm run build               # emits dist/ — tests and the CLI run from there
```

Optional: `npm link` puts an `ardusim` binary on your PATH.
</details>

## Usage

```
ardusim run <sketch.ino> [options]     compile (cached), then simulate
  --chip <name>       target chip: uno (ATmega328P, default) or mega2560 (ATmega2560)
  --clock <mhz>       CPU clock in MHz (default: 16); sets both F_CPU and simulated clock
  --duration <sec>    stop after this many simulated seconds (default: run until Ctrl-C)
  --pins <list>       trace pin transitions to stderr, e.g. --pins 13 or --pins 9,13
                      (uno: D0–D13 as 0–13; mega2560: D0–D69 as 0–69; analog pins not supported in v1)
  --realtime          throttle the simulation to wall clock
  --fresh-eeprom      start from a blank EEPROM and save nothing at exit

ardusim compile <sketch.ino> [--chip <name>] [--clock <mhz>]  compile to Intel HEX and print the path
ardusim update                        update to the latest installed ref
ardusim uninstall                     remove the install and symlink
ardusim --help | -h                    show usage
ardusim --version | -V                 print the version
```

**Output split: Serial → stdout, pin trace → stderr.** Redirect them
independently:

```sh
node dist/cli.js run examples/blink.ino --duration 3 --pins 13 2>trace.log
```

- **Ctrl-C** stops a run cleanly: pending Serial output is flushed, exit code 0.
- **`--duration`** bounds *simulated* time; the default is unbounded (Ctrl-C stops it).
- **`--realtime`** paces the simulation to wall clock (1 ms of chip time = 1 ms
  of wall time) for human-speed Serial watching. Without it the engine runs as
  fast as it can — roughly 6× realtime on a typical Mac.
- **EEPROM persists between runs.** Each sketch's EEPROM is saved to
  `<sketch>.eeprom` beside it at graceful exit and reloaded on the next run —
  writes survive restarts, like the real thing. A sketch that never touches
  EEPROM leaves no file behind. `--fresh-eeprom` starts from a blank EEPROM
  and saves nothing — a clean slate for debugging. Concurrent runs on the same
  sketch are last-save-wins; a hard kill loses writes since the last save.

**Typing into a running sketch.** While `ardusim run` executes, text typed at
the terminal — or piped to stdin — is fed to the sketch's Serial input at the
sketch's baud rate. Enter sends the line; read it with `Serial.read()` /
`Serial.available()`. Bytes typed before `Serial.begin()` arrive once the
sketch starts listening. On a terminal, a `>` prompt sits where you type —
redrawn after each line's response — so your input lines are easy to spot;
piped stdin gets no prompt, so captured output stays clean. Host I/O is wired
to **Serial0/USART0** only (v1): on the Mega, Serial1–Serial3 are simulated at
chip level but their TX bytes are not surfaced to the host.

```sh
ardusim run examples/serial-echo.ino        # type, hit Enter, watch the echo
printf 'hello\n' | ardusim run examples/serial-echo.ino --duration 2
```

Compile errors print avr-gcc's output verbatim and exit 1 — no stack traces.
Compiles are cached by content hash under `build/`, so re-running an unchanged
sketch is instant.

## Examples

| Sketch | What it demonstrates |
| --- | --- |
| `examples/millis-counter.ino` | Timer0-driven `millis()` — the chip's own clock, ~1 s per line |
| `examples/blink.ino` | pin 13 toggles like the standard Blink sketch |
| `examples/button-interrupt.ino` | INT0 falling-edge ISR on pin 2 (`INPUT_PULLUP` button) |
| `examples/pwm-fade.ino` | `analogWrite` duty ramp on pin 9 (Timer1 / OC1A) |
| `examples/adc-read.ino` | `analogRead(A0)` completes on the virtual ADC |
| `examples/serial-echo.ino` | type into a running sketch — stdin reaches `Serial.read()` |
| `examples/eeprom-remember.ino` | type a note — EEPROM remembers it on the next run |
| `examples/neural-network.ino` | backprop neural net training on digit patterns — float math, live Serial output |

```sh
node dist/cli.js run examples/pwm-fade.ino --duration 2 --pins 9
```

## Offline guarantee

After the one-time setup above, **ardusim never touches the network**. The
Arduino core is vendored in-tree (`vendor/arduino-core`, pinned release
recorded in `vendor/VERSION`) and every compile happens locally with avr-gcc.

## Licenses

- **ardusim** — MIT (see `LICENSE`).
- **Vendored Arduino core** — LGPL-2.1-or-later; ArduinoCore-avr 1.8.8,
  subset `cores/arduino` + all variants + `libraries/EEPROM/src` (see
  `vendor/arduino-core/NOTICE`). Firmware compiled from sketches links against
  the LGPL core.
- **avr8js** — MIT (https://github.com/wokwi/avr8js).
