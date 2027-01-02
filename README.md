# ardusim

**Real Arduino machine code on an emulated AVR or a QEMU-backed Renesas RA4M1 — no API shims.**

ardusim compiles your `.ino` sketches with the real toolchain (the same compiler
family the Arduino toolchain uses, against vendored Arduino cores) and runs the
resulting firmware on a simulator.

Supported targets:

- **ATmega328P** (Arduino Uno, `--chip uno`, default) and **ATmega2560** (Arduino
  Mega 2560, `--chip mega2560`) — hand-assembled, cycle-accurate AVR simulation
  built from [avr8js](https://github.com/wokwi/avr8js) engine blocks, 16 MHz by
  default (configurable with `--clock`). Interrupts, UART, timers, ADC, EEPROM —
  real silicon behavior. `millis()` and `delay()` are driven by simulated chip
  cycles, never the wall clock.
- **Renesas RA4M1** (Arduino Uno R4 Minima, `--chip uno-r4`) — compiled with
  `arm-none-eabi-g++` against a vendored ArduinoCore-renesas (MINIMA) core subset
  and run under `qemu-system-arm -M arduino-uno-r4` (the
  [iory/qemu-arduino-uno-r4](https://github.com/iory/qemu-arduino-uno-r4) fork).
  This backend is **functional, not cycle-accurate**: it targets correct firmware
  behavior (`Serial`, digital GPIO, `millis()`/`delay()`), not AVR-style
  cycle timing. Default clock: 48 MHz.

No GUI, no circuit editor — a CLI that runs sketches and shows you Serial
output and pin states.

## Install (Linux & macOS)

Requirements: Node.js >= 26.

AVR targets (`uno`, `mega2560`) also need the AVR toolchain (`avr-gcc`, `avr-g++`,
`avr-objcopy`, `avr-size`):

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

On install/update the installer also attempts to install the ARM GNU toolchain (`arm-none-eabi-gcc/g++/objcopy/size`) and a prebuilt [iory/qemu-arduino-uno-r4](https://github.com/iory/qemu-arduino-uno-r4) `qemu-system-arm` for `--chip uno-r4` when missing (best-effort; the AVR toolchain remains required, the ARM/QEMU deps are optional).

<details>
<summary>Manual AVR toolchain setup (from a clone)</summary>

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

### Uno R4 (Renesas RA4M1) prerequisites

The `uno-r4` backend is functional but has external prerequisites (it fails with
an actionable error when they are missing):

- **ARM GNU toolchain**: `arm-none-eabi-gcc`, `arm-none-eabi-g++`,
  `arm-none-eabi-objcopy`, `arm-none-eabi-size` on `PATH`.
  - macOS (Homebrew): `brew install --cask gcc-arm-embedded` (or install the ARM
    GNU toolchain so the `arm-none-eabi-*` tools are on `PATH`)
  - Debian/Ubuntu: `sudo apt-get install gcc-arm-none-eabi g++-arm-none-eabi binutils-arm-none-eabi libnewlib-arm-none-eabi libstdc++-arm-none-eabi-newlib`
- **QEMU with Arduino Uno R4 machine support**: `qemu-system-arm` that supports
  `-M arduino-uno-r4`. This is provided by the
  [iory/qemu-arduino-uno-r4](https://github.com/iory/qemu-arduino-uno-r4) fork/build.
  The installer attempts to download a matching prebuilt release into
  `~/.ardusim/tools/qemu-arduino-uno-r4/` on install/update (macOS/Linux, arm64/x86_64).
  You can also install it manually and make sure its `qemu-system-arm` is on `PATH`.

## Usage

```
ardusim run <sketch.ino> [options]     compile (cached), then simulate
  --chip <name>       target chip: uno (ATmega328P, default), mega2560 (ATmega2560),
                      or uno-r4 (Renesas RA4M1 / Arduino Uno R4 Minima, functional QEMU-backed)
  --clock <mhz>       CPU clock in MHz (default: 16 for uno/mega2560, 48 for uno-r4);
                      sets F_CPU / target clock configuration
  --duration <sec>    stop after this many simulated seconds (default: run until Ctrl-C)
  --pins <list>       trace pin transitions to stderr, e.g. --pins 13 or --pins 9,13
                      (uno/uno-r4: D0–D13 as 0–13; mega2560: D0–D69 as 0–69; analog pins not supported in v1)
  --realtime          throttle the simulation to wall clock
  --fresh-eeprom      start from a blank EEPROM and save nothing at exit (Uno/Mega2560)

ardusim compile <sketch.ino> [--chip <name>] [--clock <mhz>]  compile and print the firmware path
                                                              (Intel HEX for AVR, ELF for uno-r4)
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
- **`--realtime`** paces the simulation to wall clock (1 ms of simulated time = 1 ms
  of wall time) for human-speed Serial watching. AVR also runs faster than real
  time without it (roughly 6× realtime on a typical Mac).
- **EEPROM persists between AVR runs.** Each AVR sketch's EEPROM is saved to
  `<sketch>.eeprom` beside it at graceful exit and reloaded on the next run.
  A sketch that never touches EEPROM leaves no file behind. `--fresh-eeprom`
  starts from a blank EEPROM and saves nothing. Concurrent runs on the same
  sketch are last-save-wins; a hard kill loses writes since the last save.
  (Renesas `uno-r4` data-flash EEPROM persistence is not modeled in v1.)

**Typing into a running sketch.** While `ardusim run` executes, text typed at
the terminal — or piped to stdin — is fed to the sketch's Serial input at the
sketch's baud rate. Enter sends the line; read it with `Serial.read()` /
`Serial.available()`. Bytes typed before `Serial.begin()` arrive once the
sketch starts listening. On a terminal, a `>` prompt sits where you type —
redrawn after each line's response — so your input lines are easy to spot;
piped stdin gets no prompt, so captured output stays clean. Host I/O is wired
to **Serial/Serial0 (UART)** only (v1): on the Mega, Serial1–Serial3 are simulated at
chip level but their TX bytes are not surfaced to the host.

```sh
ardusim run examples/serial-echo.ino        # type, hit Enter, watch the echo
printf 'hello\n' | ardusim run examples/serial-echo.ino --duration 2
```

Compile errors print the toolchain output verbatim and exit 1 — no stack traces.
Compiles are cached by content hash under `build/`, so re-running an unchanged
sketch is instant.

## Uno R4 (Renesas RA4M1) support status

`--chip uno-r4` targets the **Arduino Uno R4 Minima (Renesas RA4M1)** only.
It runs real compiled firmware (ELF) under QEMU (`qemu-system-arm -M arduino-uno-r4`).

**v1 supported:** `compile`, `run`, `--duration`, `--realtime`, `--pins` (digital
GPIO for mapped pins; e.g. `--pins 13` traces D13 / P111), `Serial` over the
SCI9 UART stdio path (build uses `-DNO_USB`), and `millis()`/`delay()`.

**v1 unsupported / not modeled (clear errors or no-ops):** USB-CDC `Serial`,
ADC, PWM/`analogWrite` fidelity, I2C/SPI, DMA, WiFi, EEPROM/data-flash
persistence. The backend is **functional, not cycle-accurate** — do not expect
AVR-style cycle timing.

**Digital pin mapping (v1):** D0-D13 map to the real Uno R4 Minima RA4M1 ports
(including D13 = P111 / PORT1 bit 11). Analog-pin tracing is not supported.

## Examples

| Sketch | Target | What it demonstrates |
| --- | --- | --- |
| `examples/millis-counter.ino` | AVR (uno/mega2560) | Timer0-driven `millis()` — the chip's own clock, ~1 s per line |
| `examples/blink.ino` | AVR (uno/mega2560) | pin 13 toggles like the standard Blink sketch |
| `examples/button-interrupt.ino` | AVR (uno/mega2560) | INT0 falling-edge ISR on pin 2 (`INPUT_PULLUP` button) |
| `examples/pwm-fade.ino` | AVR (uno/mega2560) | `analogWrite` duty ramp on pin 9 (Timer1 / OC1A) |
| `examples/adc-read.ino` | AVR (uno/mega2560) | `analogRead(A0)` completes on the virtual ADC |
| `examples/serial-echo.ino` | AVR (uno/mega2560) | type into a running sketch — stdin reaches `Serial.read()` |
| `examples/eeprom-remember.ino` | AVR (uno/mega2560) | type a note — EEPROM remembers it on the next run |
| `examples/neural-network.ino` | AVR (uno/mega2560) | backprop neural net training on digit patterns — float math, live Serial output |
| `examples/uno-r4-blink.ino` | uno-r4 (Renesas RA4M1) | D13 blink via real RA4M1 GPIO (functional QEMU backend) |
| `examples/uno-r4-serial.ino` | uno-r4 (Renesas RA4M1) | `Serial` over SCI9 stdio + `millis()` timing |

```sh
# AVR
node dist/cli.js run examples/pwm-fade.ino --duration 2 --pins 9

# Uno R4 Minima (requires arm-none-eabi toolchain + qemu-system-arm arduino-uno-r4)
node dist/cli.js run examples/uno-r4-blink.ino --chip uno-r4 --duration 3 --pins 13
node dist/cli.js run examples/uno-r4-serial.ino --chip uno-r4 --duration 3
```

## Offline guarantee

After the one-time setup above, **ardusim never touches the network**. The
Arduino cores are vendored in-tree (`vendor/arduino-core` for AVR,
`vendor/arduino-renesas-uno-r4` for Uno R4, pinned versions recorded in their
`VERSION` files) and every compile happens locally with the installed toolchain.

## Licenses

- **ardusim** — MIT (see `LICENSE`).
- **Vendored Arduino AVR core** — LGPL-2.1-or-later; ArduinoCore-avr 1.8.8,
  subset `cores/arduino` + all variants + `libraries/EEPROM/src` (see
  `vendor/arduino-core/NOTICE`). Firmware compiled from sketches links against
  the LGPL core.
- **Vendored Arduino Renesas core** — see `vendor/arduino-renesas-uno-r4/` for
  upstream licensing/provenance notices included with the vendored subset.
- **avr8js** — MIT (https://github.com/wokwi/avr8js).
