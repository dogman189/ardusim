# Arduino Uno R4 (Renesas RA4M1) vendored core subset

This directory vendors the **real** ArduinoCore-renesas core files needed to
compile Arduino Uno R4 Minima sketches with `arm-none-eabi-g++` for the
`ardusim` functional emulator (QEMU `arduino-uno-r4`).

## Provenance

- **ArduinoCore-renesas** (core/variant/FSP config/linker/libfsp)
  - Source: https://github.com/arduino/ArduinoCore-renesas
  - Version/tag: `1.3.2`
  - Files: `cores/arduino/` (except `cores/arduino/api/`), `variants/MINIMA/`
  - License: MIT (see `LICENSE`, copied from ArduinoCore-renesas 1.3.2)

- **ArduinoCore-API** (Arduino API layer under `cores/arduino/api/`)
  - Source: https://github.com/arduino/ArduinoCore-API
  - Version/tag: `1.5.1`
  - Files: `cores/arduino/api/`
  - License: GNU LGPL v2.1 or later, per source file headers (see
    `LICENSE.ArduinoCore-API`, LGPL-2.1 text)

## What's included

- `cores/arduino/` — real ArduinoCore-renesas core sources (MIT).
- `cores/arduino/api/` — real ArduinoCore-API sources (LGPL-2.1-or-later).
- `variants/MINIMA/` — real MINIMA variant: `variant.cpp`, `pins_arduino.h`,
  `pinmux.inc`, linker scripts (`fsp.ld`, `memory_regions.ld`), FSP config
  headers (`includes/`), and prebuilt `libs/libfsp.a`.
- `LICENSE` — ArduinoCore-renesas MIT license.
- `LICENSE.ArduinoCore-API` — ArduinoCore-API LGPL-2.1 license text.

## Build notes (ardusim)

- Target: Arduino Uno R4 **Minima** (Renesas RA4M1, Cortex-M4F).
- Built with `-DNO_USB` so `Serial` maps to UART (`_UART1_` / SCI9) as expected
  by the QEMU `arduino-uno-r4` machine (stdio-wired SCI9).
- Key defines: `ARDUINO_UNOR4_MINIMA`, `ARDUINO_ARCH_RENESAS`,
  `ARDUINO_ARCH_RENESAS_UNO`, `_RA_CORE=CM4`, `_RENESAS_RA_`, `F_CPU=48000000L`.
- Linked against the vendored `libfsp.a` and the variant `fsp.ld` linker script.

## Scope

This is a minimal-but-real vendored subset for functional emulation. It is not
a full Arduino board package install.
