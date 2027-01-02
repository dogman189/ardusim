# Arduino Uno R4 (Renesas RA4M1) vendored core subset

This directory vendors the **real** ArduinoCore-renesas core files needed to
compile Arduino Uno R4 Minima sketches with `arm-none-eabi-g++` for the
`ardusim` functional emulator (QEMU `arduino-uno-r4`).

## Provenance

- **Source repo:** https://github.com/arduino/ArduinoCore-renesas
- **Version/tag:** `1.3.2` (Arduino Renesas UNO core)
- **Commit (tag):** `1.3.2` tag from the upstream repo (fetched 2027-01-01 for vendoring)
- **Variant:** `MINIMA` (`variants/MINIMA/`)
- **Core:** `cores/arduino/` (real core sources; USB/tinyusb/cm_backtrace are present in tree but excluded from the NO_USB build)
- **ArduinoCore-API:** https://github.com/arduino/ArduinoCore-API `1.5.1` (`cores/arduino/api/`)

## What's included

- `cores/arduino/` — real ArduinoCore-renesas core sources.
- `cores/arduino/api/` — real ArduinoCore-API sources (String/Print/Stream/etc.).
- `variants/MINIMA/` — real MINIMA variant: `variant.cpp`, `pins_arduino.h`,
  `pinmux.inc`, linker scripts (`fsp.ld`, `memory_regions.ld`), FSP config
  headers (`includes/`), and prebuilt `libs/libfsp.a`.
- `LICENSE` — upstream license (LGPL-2.1, from ArduinoCore-renesas).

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
