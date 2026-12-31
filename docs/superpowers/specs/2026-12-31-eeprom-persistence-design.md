# Design: EEPROM persistence across `ardusim run` invocations

**Status:** Draft — awaiting partner approval (2026-12-31)

## Intent & why

The emulated ATmega328P's EEPROM goes blank on every run: `createChip()`
(`src/chip.ts`) builds a fresh in-memory `EEPROMMemoryBackend` per chip, and
nothing is written to disk. On real hardware EEPROM is non-volatile — a sketch
that saves settings, the board gets power-cycled, expects the data to be there.
The user wants that: run a sketch that writes EEPROM, stop it, run it again,
the writes are still there.

Decision the partner made in conversation, 2026-12-31:

- **Default-on, sketch-keyed persistence** (Approach A): `ardusim run foo.ino`
  uses `foo.eeprom` beside the sketch — loaded if present, saved at graceful
  exit. Not an opt-in flag.

## Goals

1. EEPROM writes survive across separate `ardusim run` invocations of the same
   sketch.
2. A first run with no state file behaves exactly as today (blank, all `0xff`).
3. `--fresh-eeprom` gives a clean slate for debugging.
4. A sketch that never touches EEPROM leaves no file behind.
5. The chip module stays free of filesystem I/O — the CLI owns the path and
   the save.

## Non-goals

- No changes to avr8js or the vendored core.
- No crash-resilient save: `kill -9` or an uncaught exception mid-run loses
  writes since the last save. Real hardware wouldn't; accepted for v1.
- No EEPROM sharing across sketches, no file format beyond raw bytes, no
  locking for concurrent runs (last save wins — known limitation, one doc line).
- No `ardusim compile` changes (no chip involved).

## Constraints

- avr8js `EEPROMBackend` is `readMemory`/`writeMemory`/`eraseMemory`;
  `AVREEPROM` takes one in its constructor — the wiring point is
  `src/chip.ts:145`.
- `EEPROMMemoryBackend.memory` is public readonly: compose/delegate to it so
  write/erase semantics (AND-on-write, `0xff` erase, cycle timing) stay
  byte-identical to today.
- The CLI's exit path converges on `flushAndExit(0)` (`src/cli.ts`) for both
  `--duration` end and Ctrl-C; the save slots in just before that flush.
- State persists across sketch edits — same board, new firmware, like hardware.
  (This is why the build-cache location was rejected: its hash changes on every
  edit, so EEPROM contents would vanish on every recompile.)

## Approach (partner picked: default-on, sketch-keyed)

- **State file:** `<sketch-dir>/<basename>.eeprom` — raw 1024 bytes, one per
  EEPROM address, no header. Missing file = blank (all `0xff`, today's
  behavior). A short file pads the remainder with `0xff`; a long one uses the
  first 1024 bytes. *(padding rule: my call)*
- **Backend:** new `src/eepromFile.ts` — `FileEEPROMBackend` wrapping
  `EEPROMMemoryBackend`: reads the file at construction (if it exists),
  exposes `save()`. The CLI constructs it and passes it through a new optional
  seam: `createChip(options?: { eepromBackend?: EEPROMBackend })`.
- **Save rule (my call):** at exit, save *unless* the file never existed and
  memory is all `0xff` — so EEPROM-free sketches (every current example and
  e2e test) leave nothing behind, and the feature stays invisible until a
  sketch actually uses EEPROM.
- **`--fresh-eeprom` (my call):** blank EEPROM *and no save at all* — pure
  scratch, zero side effects. Reproduces a first run; ideal for debugging
  "works on run 1, not run 2".
- **Docs:** one line each in `--help` and the README's run-options section.

**Alternatives considered and rejected:**

- *Opt-in `--eeprom-file <path>`* (Approach B) — explicit and zero-surprise,
  but the config-survives-restart case then requires remembering a flag every
  run, and it's less faithful to the hardware. Partner picked default-on.
- *State in `build/<hash>/eeprom.bin`* — rejected: the hash changes on every
  sketch edit, losing EEPROM contents on every recompile.

## Testing

- **Unit** (`test/eepromFile.test.ts`): save/load round-trip; missing file →
  blank `0xff`; short-file padding; long-file truncation.
- **E2E** (pattern of `test/cli-e2e.test.ts`): new fixture sketch that counts
  boots in EEPROM address 0 (`0xff` sentinel → start at 0, then increment) and
  prints the count. Copy it to a temp dir, run twice: `boot 1`, then `boot 2`.
  With `--fresh-eeprom`: `boot 1` again. Plus: running `examples/blink.ino`
  creates no `.eeprom` file (the invisibility rule).
- **Chip-level:** `createChip` with a `FileEEPROMBackend` on a temp path —
  EEPROM reads reflect the file's contents.
- Existing tests must keep passing: EEPROM-free sketches see byte-for-byte
  today's behavior, and the save rule leaves no files behind.

## Left to the builder

- Exact shape of `FileEEPROMBackend` (composition vs. own `Uint8Array`) and
  the `createChip` options type name; chip.ts gains no fs imports.
- Export `EEPROM_BYTES` (or equivalent) so the CLI/backend size the file
  consistently with the chip.
- Fixture sketch + temp-dir handling for the e2e test (no `.eeprom` files
  left in `test/fixtures` or `examples`); consider `*.eeprom` in `.gitignore`.
- Version bump per repo convention (0.2.0 → 0.3.0, separate commit like the
  previous bump).