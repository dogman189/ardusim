# Startup utilization chart — design

**Date:** 2027-01-01 · **Status:** approved ("go for it") · **Size:** small change

## Intent and why

`ardusim run` already prints a flash/RAM banner and a sections table (both
approved; both stderr, before run output). A utilization chart makes the
footprint visual: one bar per memory space, each loaded section a block sized
by its real byte count, free space trailing, and a free-byte count. The
trigger: a chart mockup the partner saw drew `.text` as a single block
covering all of flash — wrong. This design makes that structurally impossible:
bars are computed from section sizes, and tests pin blink's exact bar.

## Goals / non-goals

- Goal: visual proportion of flash and sram on every run, under the table,
  stderr, before any run output.
- Goal: the chart's arithmetic mirrors avr-size (flash = text + data image,
  sram = data + bss), so bars and banner can never disagree.
- Non-goal: address-accurate memory map (the table carries addresses).
- Non-goal: colors, GUI, terminal-width adaptation.

## Approaches considered

1. **Plain % bars** (fill by usage %, no sections) — rejected: shows no
   `.text` block at all; adds nothing over the banner's percentages.
2. **Address map** (segments placed at real addresses, gaps included) —
   rejected: the 328P data-space layout (register window vs SRAM) makes the
   map ambiguous, and sub-cell sections would mislead.
3. **Per-space utilization map** (chosen): each space a 40-cell bar; sections
   in that space as proportional segments; `░` free; trailing free count.
   Deterministic, mirrors avr-size, testable to the byte.

## The change

Added under the existing table, all on stderr:

```
flash |██████████████████████████░░░░░░░░░░░░░░| 11540 free
sram  |█████░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░|  1782 free
```

Decisions (partner-approved design; calls below are mine):

- Flash bar = sections with a flash LMA (`.text`, `.data` image); sram bar =
  sections with an sram VMA (`.data`, `.bss`). `.data` appears in both bars,
  matching the banner's flash = text + data, ram = data + bss.
- Segments sorted by address within each bar; free bytes clamped at 0, used
  cells at the bar width.
- Fixed 40-cell width — deterministic, since stderr gets redirected to files
  in this repo's own workflows. (call)
- `█` used / `░` free, no per-section characters — the table above is the
  legend, in the same order. (call)
- Segments rounded to whole cells, no minimum: a 72-byte `.data` image is 0
  cells on the flash bar; exact numbers live in the table. (call)
- Free count right-aligned to 5 columns so the two `free` words line up. (call)
- Additive: banner and table stay exactly as they are.

## Where it touches

- `src/usage.ts`: new pure `formatChart(sections)`, reusing `Section`,
  `DATA_SPACE_BASE`, `FLASH_BYTES`/`SRAM_BYTES`.
- `src/cli.ts`: extend the existing best-effort stderr block to emit banner +
  table + chart in one write.
- Tests: unit pins `formatChart` on blink's real geometry (hardcoded, the way
  the `formatSections` test does — no toolchain brittleness); e2e asserts the
  chart sits under the table and each bar's free count plus the banner's
  bytes reconcile to the chip total.