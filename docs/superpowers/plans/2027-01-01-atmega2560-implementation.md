# ATmega2560 (Arduino Mega) support — implementation plan

**Spec:** `docs/superpowers/specs/2027-01-01-atmega2560-design.md` (commit `5d64eb9`) — approved.
Every register address, interrupt vector, and pin assignment in that spec was verified
against `iomxx0_1.h` and a compiled Mega spike ELF. Tasks cite the spec instead of
re-deriving data; re-verify against the spec's tables before assembling (spec §Risks).

> **For agentic workers:** REQUIRED SUB-SKILL: use the `subagent-driven-development` skill
> (recommended) or `executing-plans` to implement this plan task-by-task. Steps use
> checkbox (`- [ ]`) syntax. Build/test flow: `npm test` = `npm run build && node --test test/`;
> tests import compiled `../dist/*.js`, so **rebuild before every test run**.

**Goal:** compile `.ino` sketches for `atmega2560` and run them on an emulated ATmega2560
(Arduino Mega 2560) with the same CLI workflow as the Uno. Uno stays the default chip.

**Architecture:** a second `Chip` implementation (`src/chipMega.ts`) assembled from the same
avr8js engine blocks with 2560-specific peripheral configs. Configs are **spread-clones** of
the bundled avr8js configs with 2560 overrides (or hand-built fresh) — never mutate shared
avr8js objects. Chip-agnostic logic (hex loading, serial pump) is extracted into shared
modules first so both chips share it. `createChip()` dispatches on `options.chip`.

**Tech stack:** TypeScript 5.9, avr8js 0.21.2, avr-gcc 9.5.0 (`-mmcu=atmega2560`),
Node ≥ 26 test runner.

## Global constraints

- **The Uno (328P) path stays byte-identical.** The full existing suite passes unchanged
  after every task. Existing assertions are pinned and must not be edited: usage banner
  wording (`flash: 21228/32768 bytes (65%), ram: 266/2048 bytes (13%)`), Uno pin error
  messages (`pin ${pin} has no digital port (A6/A7 are ADC-only)`,
  `invalid pin ${pin} (Uno pins are 0-13)`, CLI
  `pin "${trimmed}" out of range (use D0-D13 as 0-13; analog-pin tracing is not supported in v1)`),
  EEPROM save length (`EEPROM_BYTES` = 1024).
- **Default chip is `uno`** everywhere: `createChip()`, `parseArgs`, compile cache.
- **Never mutate bundled avr8js config objects.** Every Mega config is a spread-clone
  (`{ ...bundled, overrides }`) or hand-built fresh.
- **Interrupt `address` = flash word index = 2 × 0-based vector number** (avr8js does
  `cpu.pc = addr`; verified against the spike ELF: TIMER0_OVF vector 23 → 0x2E). All Mega
  vectors ≤ 0x70 < `MAX_INTERRUPTS` (128).
- **Mega's four 16-bit timers (1/3/4/5) override `OCFC`/`OCIEC` to `0x08`** (bundled
  `defaultTimerBits` ships 0/"Unused"). COMPC is register fidelity only — not wired to
  `analogWrite`. Safe because `setInterruptFlag` only queues when the live enable bit is set.
- **Mega port configs null the bundled 328P `pinChange` vectors** (portC's PCINT1 = 0x08
  would land on Mega INT3; portD's PCINT2 = 0x0A on Mega INT4). PCINT wiring is explicit
  (see reference data): PCINT0 → portB (vector 0x12), PCINT2 → portK (vector 0x16),
  PCINT1 unwired — the variant's `digitalPinToPCICRbit` wires only ports B and K
  (verified: `vendor/arduino-core/variants/mega/pins_arduino.h` lines 94–100).
- **Host-wired serial is Serial0/USART0 only** (v1 scope). Serial1–3 are simulated at chip
  level (registers, interrupts, baud timing) but their TX bytes go nowhere — documented.
- Every task ends with a green full-suite run and a commit (short imperative prefix:
  `chip:`, `pins:`, `compile:`, `cli:`, `test:`, `docs:`); commit docs by path.

## Review focus

Each line is pinned by a test in the owning task:

1. **Uno path byte-identical** — full suite green after every task, zero edits to existing
   assertions (all tasks; regressions caught by tasks 1, 2, 6, 7).
2. **Hex loader handles >64 KB flash without regressing 328P** — `test/hex.test.ts` (task 1).
3. **Mega interrupt vectors reach the right handlers** (word-index addressing, pc22Bits
   3-byte frames) — `test/mega-interrupt.test.ts` (task 11) + keystone blink in
   `test/chipMega.test.ts` (task 8: `delay()` never returns if TIMER0_OVF is wrong).
4. **Mega timers drive compare pins** (D9/TIMER2B PWM) without touching 328P timers —
   `test/mega-pwm.test.ts` (task 9).
5. **Mega ADC completes on the MUX5 path (A10) and Mega runs report 2560 sizing** —
   `test/mega-adc.test.ts` (task 10) + cli-e2e banner (task 13).

## Spec verification-plan coverage

| Spec item (lines 166–182) | Covered by |
|---|---|
| 1. Compile for mega2560; extended-address records | tasks 1 (synthetic hex) + 6 (compile target) |
| 2. Run: blink pin 13, millis/delay, serial echo | task 8 (keystone smoke) |
| 3. ADC A0 + A10 (MUX5) | task 10 |
| 4. PWM on D9 (TIMER2B) | task 9 |
| 5. EEPROM 4 KB round-trip + file persistence | tasks 5 (backend) + 12 (chip wiring) |
| 6. Interrupts D2 (INT4/EICRB) + D21 (INT0/EICRA) | task 11 |
| 7. Full suite unchanged | global constraint, checked every task |

## Reference data (verified — do not re-derive)

### Interrupt vectors (flash word addresses; = 2 × vector number)

| Peripheral | Word addresses |
|---|---|
| INT0–INT7 | 0x02, 0x04, 0x06, 0x08, 0x0A, 0x0C, 0x0E, 0x10 |
| PCINT0 / PCINT1 / PCINT2 | 0x12 / 0x14 / 0x16 |
| WDT | 0x18 |
| TIMER2 COMPA/COMPB/OVF | 0x1A / 0x1C / 0x1E |
| TIMER1 CAPT/COMPA/COMPB/COMPC/OVF | 0x20 / 0x22 / 0x24 / 0x26 / 0x28 |
| TIMER0 COMPA/COMPB/OVF | 0x2A / 0x2C / 0x2E |
| SPI | 0x30 |
| USART0 RX/UDRE/TX | 0x32 / 0x34 / 0x36 |
| ANALOG_COMP | 0x38 (vector exists; no comparator peripheral in v1) |
| ADC | 0x3A |
| EE_READY | 0x3C |
| TIMER3 CAPT/COMPA/COMPB/COMPC/OVF | 0x3E / 0x40 / 0x42 / 0x44 / 0x46 |
| USART1 RX/UDRE/TX | 0x48 / 0x4A / 0x4C |
| TWI | 0x4E |
| SPM | 0x50 (unused in v1) |
| TIMER4 CAPT/COMPA/COMPB/COMPC/OVF | 0x52 / 0x54 / 0x56 / 0x58 / 0x5A |
| TIMER5 CAPT/COMPA/COMPB/COMPC/OVF | 0x5C / 0x5E / 0x60 / 0x62 / 0x64 |
| USART2 RX/UDRE/TX | 0x66 / 0x68 / 0x6A |
| USART3 RX/UDRE/TX | 0x6C / 0x6E / 0x70 |

### Register blocks (spec lines 62–142, verified against `iomxx0_1.h`)

- Ports: A 0x20–0x22, B 0x23–0x25, C 0x26–0x28, D 0x29–0x2B, E 0x2C–0x2E, F 0x2F–0x31,
  G 0x32–0x34 (all identical to 328P); H 0x100–0x102, J 0x103–0x105, K 0x106–0x108,
  L 0x109–0x10B. The bundled avr8js `portAConfig`…`portLConfig` (no port I) **already
  carry these addresses** (verified) — only the per-pin `externalInterrupts` arrays and
  `pinChange` need rewiring.
- INT: EICRA 0x69, EICRB 0x6A, EIMSK 0x3D, EIFR 0x3C. PCINT: PCICR 0x68, PCIFR 0x3B,
  PCMSK0/1/2 0x6B/0x6C/0x6D (identical to 328P).
- Timer0: TCCR0A 0x44, TCNT0 0x46, OCR0A/B 0x47/0x48, TIFR0 0x35, TIMSK0 0x6E.
  Timer1: 0x80–0x8D (TCCR1C 0x82, OCR1C 0x8C), TIFR1 0x36, TIMSK1 0x6F.
  Timer2: 0xB0–0xB4 (+ ASSR 0xB6), TIFR2 0x37, TIMSK2 0x70.
  Timer3: 0x90–0x9C, TIFR3 0x38, TIMSK3 0x71. Timer4: 0xA0–0xAC, TIFR4 0x39, TIMSK4 0x72.
  Timer5: 0x120–0x12C, TIFR5 0x3A, TIMSK5 0x73.
  16-bit timers additionally have OCFC/OCIEC at bit 3 (0x08) — verified bit positions
  (TOV/OCFA/OCFB are bits 0/1/2 on all timers, matching `defaultTimerBits`).
- USART0 0xC0–0xC6 (identical to 328P); USART1 0xC8–0xCE; USART2 0xD0–0xD6;
  USART3 0x130–0x136. Field names in bundled usart configs:
  `rxCompleteInterrupt` / `dataRegisterEmptyInterrupt` / `txCompleteInterrupt` +
  `UCSRA/B/C`, `UBRRL/H`, `UDR`.
- ADC: ADCSRA 0x7A, ADCSRB 0x7B, ADCL 0x78, ADCH 0x79, ADMUX 0x7C, DIDR0 0x7E
  (identical to 328P). EEPROM: EECR 0x3F, EEDR 0x40, EEAR 0x41–0x42 (identical to 328P).
  SPI 0x4C–0x4E; TWI 0xB8–0xBD (`twiInterrupt` field); WDTCSR 0x60, MCUSR 0x54
  (`watchdogInterrupt` field; `spiConfig.spiInterrupt`, `eepromConfig.eepromReadyInterrupt`).
- avr8js `AVREEPROM` composes `addr = (EEARH << 8) | EEARL` (verified) → 4 KB addresses work.

### Mega pin map (70 pins; `vendor/arduino-core/variants/mega/pins_arduino.h`)

All 70 have port+bit (no ADC-only pins, unlike Uno A6/A7). LED_BUILTIN = 13.

| Pin | Port.bit | Pin | Port.bit | Pin | Port.bit | Pin | Port.bit |
|---|---|---|---|---|---|---|---|
| 0 | E.0 | 1 | E.1 | 2 | E.4 | 3 | E.5 |
| 4 | G.5 | 5 | E.3 | 6 | H.3 | 7 | H.4 |
| 8 | H.5 | 9 | H.6 | 10 | B.4 | 11 | B.5 |
| 12 | B.6 | 13 | B.7 | 14 | J.1 | 15 | J.0 |
| 16 | H.1 | 17 | H.0 | 18 | D.3 | 19 | D.2 |
| 20 | D.1 | 21 | D.0 | 22 | A.0 | 23 | A.1 |
| 24 | A.2 | 25 | A.3 | 26 | A.4 | 27 | A.5 |
| 28 | A.6 | 29 | A.7 | 30 | C.7 | 31 | C.6 |
| 32 | C.5 | 33 | C.4 | 34 | C.3 | 35 | C.2 |
| 36 | C.1 | 37 | C.0 | 38 | D.7 | 39 | G.2 |
| 40 | G.1 | 41 | G.0 | 42 | L.7 | 43 | L.6 |
| 44 | L.5 | 45 | L.4 | 46 | L.3 | 47 | L.2 |
| 48 | L.1 | 49 | L.0 | 50 | B.3 | 51 | B.2 |
| 52 | B.1 | 53 | B.0 | 54 | F.0 | 55 | F.1 |
| 56 | F.2 | 57 | F.3 | 58 | F.4 | 59 | F.5 |
| 60 | F.6 | 61 | F.7 | 62 | K.0 | 63 | K.1 |
| 64 | K.2 | 65 | K.3 | 66 | K.4 | 67 | K.5 |
| 68 | K.6 | 69 | K.7 | | | | |

Analog pins: A0–A7 = D54–D61 (PF0–PF7); A8–A15 = D62–D69 (PK0–PK7).

### PWM / timer map (variant `digital_pin_to_timer_PGM`)

| Pin | Timer | Pin | Timer | Pin | Timer |
|---|---|---|---|---|---|
| D2 | TIMER3B | D5 | TIMER3A | D9 | TIMER2B |
| D3 | TIMER3C | D6 | TIMER4A | D10 | TIMER2A |
| D4 | TIMER0B | D7 | TIMER4B | D11 | TIMER1A |
| D8 | TIMER4C | D44 | TIMER3C | D45 | TIMER3B |
| D12 | TIMER1B | D13 | TIMER0A | D46 | TIMER3A |

Compare-pin wiring per chip assembly: timer0A/B → PB7/PG5; timer1A/B → PB5/PB6;
timer2A/B → PB4/PH6; timer3A/B/C → PE3/PE4/PE5; timer4A/B/C → PH3/PH4/PH5;
timer5A/B/C → PL3/PL4/PL5. avr8js drives comp pins via `port.timerOverridePin(compPin,
value)` (Toggle mode in PWM) → fires `externalClockListeners` → pin trace/getPin works.
COMPC (timers 1/3/4/5) is not wired to a pin.

### External interrupt / pin-change wiring

INT object shape: `{ EICR, EIMSK, EIFR, index, iscOffset, interrupt }`.
`AVRIOPort` watches `externalInterrupts[pin]` **by array position** — placement, not
object contents, ties an interrupt to a pin. `toggleInterrupt` gates on the live EIMSK
bit; `attachInterruptHook` iterates all `cpu.gpioPorts` on every write, so portD+portE
sharing EIMSK 0x3D is safe (verified).

| Port | externalInterrupts[0..7] | pinChange |
|---|---|---|
| B | — (none) | PCINT0 clone, vector 0x12 |
| C | — | **null** (bundled PCINT1 carries 328P vector 0x08) |
| D | INT0, INT1, INT2*, INT3*, null, null, null, null | **null** (bundled PCINT2 carries 0x0A) |
| E | null, null, null, null, INT4*, INT5*, INT6*, INT7* | null |
| K | — | PCINT2 clone, vector 0x16 |
| A/F/G/H/J/L | — | null |

\* hand-built: INT0/INT1 reuse the bundled objects as-is (EICR 0x69, EIMSK 0x3D,
EIFR 0x3C, vectors 0x02/0x04 — all 2560-correct) at portD positions 0/1 (the bundled
328P config sits them at 2/3). INT2/INT3: `{ EICR: 0x69, iscOffset: 4/6, interrupt:
0x06/0x08 }` at portD 2/3. INT4–INT7: `{ EICR: 0x6A, iscOffset: 0/2/4/6, interrupt:
0x0A/0x0C/0x0E/0x10 }` at portE 4–7. INT6/7 (PE6/PE7) are not broken out to digital
pins but are wired for fidelity.

### Core API → hardware INT (vendored `WInterrupts.c` + variant; spec lines 94–99)

| Attach number | Hardware INT | Pin (port) | EICR |
|---|---|---|---|
| 0 | INT4 | D2 (PE4) | EICRB 0x6A |
| 1 | INT5 | D3 (PE5) | EICRB |
| 2 | INT0 | D21 (PD0) | EICRA 0x69 |
| 3 | INT1 | D20 (PD1) | EICRA |
| 4 | INT2 | D19 (PD2) | EICRA |
| 5 | INT3 | D18 (PD3) | EICRA |
| 6 | INT6 | PE6 (not broken out) | EICRB |
| 7 | INT7 | PE7 (not broken out) | EICRB |

The sketch's pin choice is already encoded in the compiled image; the simulator
dispatches by hardware INT number only. `examples/button-interrupt.ino` (pin 2 →
INT4/PE4) works on Mega unchanged.

### Chip build constants

- CPU: `new CPU(new Uint16Array(0x20000), 0x2100)` — flash 262144 bytes (256 KB,
  128 K words), data window 0x2200 bytes, reset SP = 0x21FF = RAMEND (8 KB SRAM).
  `pc22Bits` auto-enables (progMem bytes 0x40000 > 0x20000); 3-byte interrupt frames —
  push and pop both honor it (verified; the keystone millis/delay smoke catches any
  mismatch).
- `CYCLES_PER_MS = 16000` (same as 328P).
- Sizes: flash 262144 / SRAM 8192 / EEPROM 4096.
- ADC config shape: `numChannels: 16`, `muxInputMask: 0x3f`, `muxChannels` keyed 0–7
  (channels 0–7) and 32–39 (channels 8–15), all SingleEnded; `adcReferences` stays the
  bundled 4-entry list (2560 has no REFS2). avr8js decodes
  `channel = (ADMUX & 0x1f) | (ADCSRB bit3 ? 0x20 : 0)`, `&= muxInputMask`; an unknown
  channel falls back to 0 and **completes normally** (verified) — so the MUX5 proof is
  the config-shape test plus the behavioral A10 completion test.

---

## Task 1: hex — type-04 extended-address records

Mega sketches over 64 KB emit type-04 extended-address records; the current loader is
type-00 only. Shared upgrade; the 328P path simply never exercises it. Type-05 is not
emitted by avr-objcopy and is skipped.

**Files:**
- Create: `src/hex.ts` — pure decoder extracted from `src/chip.ts`'s `loadHex` internals.
- Modify: `src/chip.ts` — `loadHex` becomes a thin wrapper (decode + copy into CPU flash);
  328P behavior byte-identical.
- Test: `test/hex.test.ts` (new) — synthetic fixtures, no compiled artifacts needed.

**Interfaces:**
- Produces: `decodeHex(hex: string): Uint16Array` — type-00 data records with type-04
  segment-base tracking (`fullAddr = segmentBase + recordOffset`); type-05 ignored;
  unknown record types throw with a clear message. Word packing: little-endian byte
  pairs, same as the current loader.
- Consumes: nothing.

**Steps:**
- [ ] Write failing test `test/hex.test.ts` with this fixture (checksums pre-verified):
  ```
  :03000000AABBCCCC
  :020000040001F9
  :03000000DDEEFF33
  :0300000511223392
  ```
  Assert: `decodeHex` returns a flash array where word[0] === 0xBBAA (bytes AA BB CC at
  0x0000, little-endian pairs) and word[0x8000] === 0xEEDD (bytes DD EE at 0x10000 via
  the type-04 segment base 0x0001); the type-05 line changes nothing (if wrongly treated
  as data, word[0] would be corrupted); decoding does not throw.
- [ ] Run `npm run build && node --test test/hex.test.ts` → fails (module does not exist).
- [ ] Implement `src/hex.ts`: move the current parsing out of `chip.ts`; add type-04 base
  tracking; skip type-05; throw on unknown types. Wire `chip.ts` `loadHex` to it.
- [ ] Run `npm test` → full suite green (existing chip/trace/adc/pwm/interrupt/serial
  tests prove the 328P path is unchanged).
- [ ] Commit: `chip: type-04 extended address records in loadHex`.

## Task 2: serialPump — extract the shared host→chip pump

The FIFO pump in `ChipImpl` (writeSerialInput + pumpSerialInput, paced at baud;
chip.ts ~lines 216–251) is chip-agnostic. Extract it so the Mega doesn't duplicate it.

**Files:**
- Create: `src/serialPump.ts`
- Modify: `src/chip.ts` — `ChipImpl` delegates to the extracted pump.

**Interfaces:**
- Produces: pump helper preserving exact FIFO semantics: bytes queued before the sketch's
  `Serial.begin()` survive until RX is enabled; appending while bytes remain unconsumed
  takes the compaction branch (tail copy + merged buffer).
- Consumes: nothing (chip-agnostic).

**Steps:**
- [ ] `npm test` → green baseline. This is a behavior-preserving refactor; the existing
  serial tests in `test/chip.test.ts` (queued-before-boot, multi-append compaction
  regression) are the spec — no new failing test.
- [ ] Extract into `src/serialPump.ts`; `ChipImpl` uses it.
- [ ] Run `npm test` → green.
- [ ] Commit: `chip: extract serial pump into serialPump.ts`.

## Task 3: pins — megaPinMap

**Files:**
- Modify: `src/pins.ts` — extend `PortId` to `"A" | "B" | ... | "L"` (no `"I"` — the 2560
  skips it); add `megaPinMap` (70 entries, digital pin → port + bit) beside `unoPinMap`;
  `LED_BUILTIN = 13` unchanged; `unoPinMap` untouched.
- Test: `test/pins.test.ts` (new — none exists today).

**Interfaces:**
- Produces: `megaPinMap` — complete pin→port/bit table from the reference data; `PortId`
  widened for the Mega's extended ports.
- Consumes: nothing.

**Steps:**
- [ ] Write failing test: map length 70; no duplicate port+bit pairs; spot checks
  (0→E.0, 2→E.4, 13→B.7, 21→D.0, 49→L.0, 54→F.0, 62→K.0, 69→K.7); every entry's port
  letter is A–L (no I). The widened `PortId` itself is enforced at build time (using a
  letter outside the union fails `npm run build`).
- [ ] Run `npm run build && node --test test/pins.test.ts` → fails.
- [ ] Implement the 70-entry table (reference data §Mega pin map) + widened `PortId`.
- [ ] Run `npm test` → green.
- [ ] Commit: `pins: mega pin map (70 pins)`.

## Task 4: ioMap — megaIoMap

Mega-specific data-space registers used by tests (spec line 56). 328P map untouched.

**Files:**
- Modify: `src/ioMap.ts` — add `megaIoMap` mirroring the existing `ioMap`/`IoRegister`
  shape (read the file first).
- Test: `test/ioMap.test.ts` (new).

**Interfaces:**
- Produces: `megaIoMap` — 2560 register addresses for the Mega-specific registers
  (EICRB 0x6A, TIFR0–5/TIMSK0–5, TCCR3/4/5 blocks, USART1–3 blocks, ports H/J/K/L).
- Consumes: spec §Register blocks (reference data above).

**Steps:**
- [ ] Write failing test asserting 2560 addresses: EICRA 0x69, EICRB 0x6A, EIMSK 0x3D,
  EIFR 0x3C, TIFR0 0x35 … TIFR5 0x3A, TIMSK0 0x6E … TIMSK5 0x73, port H 0x100–0x102,
  J 0x103–0x105, K 0x106–0x108, L 0x109–0x10B, USART1/2/3 register blocks, timer3/4/5
  register blocks — every value cross-checked against `iomxx0_1.h` and the spec table.
- [ ] Run `npm run build && node --test test/ioMap.test.ts` → fails.
- [ ] Implement `megaIoMap`; 328P `ioMap` untouched.
- [ ] Run `npm test` → green.
- [ ] Commit: `ioMap: mega register map`.

## Task 5: eepromFile — sized backend

`FileEEPROMBackend` hardcodes `EEPROM_BYTES` (1024); the Mega's 4 KB EEPROM needs a
sized backend.

**Files:**
- Modify: `src/eepromFile.ts` — `FileEEPROMBackend(path, sizeBytes?)` defaulting to the
  current `EEPROM_BYTES` (1024).
- Test: `test/eepromFile.test.ts` — extend (existing save-length assertion must pass
  unchanged).

**Interfaces:**
- Produces: `FileEEPROMBackend(path, sizeBytes = EEPROM_BYTES)` — read/write/save/load at
  the given size.
- Consumes: nothing.

**Steps:**
- [ ] Write failing test: `FileEEPROMBackend(path, 4096)` — write/read round-trip at
  address 4000; `save()` produces a 4096-byte file.
- [ ] Run `npm run build && node --test test/eepromFile.test.ts` → new test fails;
  existing 1024 assertions still pass.
- [ ] Implement the optional size parameter (default 1024).
- [ ] Run `npm test` → green.
- [ ] Commit: `eeprom: sized backend`.

## Task 6: compile — chip targets

**Files:**
- Modify: `src/compile.ts` — add `ChipName = "uno" | "mega2560"` and a `ChipTarget` table
  (`{ mcu, variantDir }`): `uno` → atmega328p/standard, `mega2560` → atmega2560/mega.
  `compileSketch(sketchPath, chip?: ChipName)` defaults to `uno`. Include the chip in the
  cache payload — `FLAGS` already contains `-mmcu` (per-chip hashes differ), but
  `VARIANT_DIR` is a separate `-I` arg **not** in the hashed payload (compile.ts
  ~lines 130–137), so the payload must include chip/variant explicitly.
- Test: `test/compile.test.ts` — extend (exists today: blink compile, gc-sections
  footprint, verbatim errors, cache invalidation on edit — all must keep passing; the
  new tests follow the existing hexPath-comparison cache convention).

**Interfaces:**
- Produces: `ChipName`, `ChipTarget`, `compileSketch(sketchPath, chip?)`.
- Consumes: nothing at runtime. Task 8's `chip.ts` will type-import `ChipName` from
  `compile.js` — verify `compile.ts` has no runtime import of `chip.ts` (type imports are
  erased; no cycle either way).

**Steps:**
- [ ] Write failing test: `compileSketch("examples/blink.ino", "mega2560")` succeeds
  (spike proved 4646 B text / 36 B data / 644 B bss); same sketch under `uno` vs
  `mega2560` produces different cache entries (different hex paths); repeated `mega2560`
  build reuses the cache (same hex path).
- [ ] Run `npm run build && node --test test/compile.test.ts` → fails.
- [ ] Implement `ChipTarget` table + chip parameter + cache-payload fix.
- [ ] Run `npm test` → green (default path unchanged; every existing test compiles 328P).
- [ ] Commit: `compile: chip targets`.

## Task 7: usage — sizing parameters

Design gap flagged during grounding: `src/usage.ts` hardcodes `FLASH_BYTES`/`SRAM_BYTES`
(328P, imported from `./chip.js`) in `formatUsage(usage)`/`formatChart(sections)`
(used at ~lines 77–79, 169). Mega runs must report 262144/8192.

**Files:**
- Modify: `src/usage.ts` — `formatUsage`/`formatChart` gain optional sizing params
  (`{ flashBytes, sramBytes }`) defaulting to the 328P constants; wording unchanged.
  `formatSections` needs no change.
- Test: `test/usage.test.ts` — extend (the pinned banner string
  `flash: 21228/32768 bytes (65%), ram: 266/2048 bytes (13%)` and chart cells must pass
  unchanged).

**Interfaces:**
- Produces: `formatUsage(usage, sizing?)`, `formatChart(sections, sizing?)` with
  328P defaults.
- Consumes: nothing.

**Steps:**
- [ ] Write failing test: Mega sizing (262144/8192) → banner contains `/262144` and
  `/8192` with the same wording shape; chart cells scale.
- [ ] Run `npm run build && node --test test/usage.test.ts` → new test fails.
- [ ] Implement optional sizing params with 328P defaults.
- [ ] Run `npm test` → green (existing wording pinned and unchanged).
- [ ] Commit: `usage: chip sizing params`.

## Task 8: chipMega — assembly + keystone smoke

The keystone task. Requires tasks 1–6 (hex, pump, pins, ioMap, eeprom size, compile).

**Files:**
- Create: `src/chipMega.ts` — `MegaChipImpl` implementing `Chip` (imported **type-only**
  from `./chip.js`; value imports: avr8js, `./hex.js`, `./serialPump.js`, `./pins.js`).
- Modify: `src/chip.ts` — `ChipOptions` gains `chip?: ChipName`; `createChip(options?)`
  dispatches on it (value import of `MegaChipImpl` from `./chipMega.js` — one direction
  only, no runtime cycle).
- Test: `test/chipMega.test.ts` (new) — keystone smoke.

**Assembly** (every address from the reference data + spec §Chip assembly details):

- CPU: `new CPU(new Uint16Array(0x20000), 0x2100)`; `CYCLES_PER_MS = 16000`.
- Ports: bundled `portAConfig`…`portLConfig` (skip port I), addresses already
  2560-correct (verified); rewire per the reference-data INT/PCINT table, **spread-clone
  every config** (never mutate the bundled objects):
  - portD: `externalInterrupts = [INT0, INT1, INT2*, INT3*, null, null, null, null]`,
    `pinChange: null`
  - portE: `externalInterrupts = [null, null, null, null, INT4*, INT5*, INT6*, INT7*]`,
    `pinChange: null`
  - portB: `pinChange` = PCINT0 clone (vector 0x12)
  - portK: `pinChange` = PCINT2 clone (vector 0x16)
  - portC: `pinChange: null`; all other ports: `pinChange: null`, no INTs.
  - A `null` pinChange entry is skipped safely by `AVRIOPort` (verified).
- INT objects per the reference-data table; INT0/INT1 reuse the bundled objects as-is
  (2560-correct), INT2/INT3/INT4–INT7 hand-built.
- Timers 0–5: hand-built per spec lines 101–117 (registers + vectors in the reference
  data). 16-bit timers (1/3/4/5) override `OCFC`/`OCIEC` to `0x08`. Compare pins per the
  timer map; COMPC not wired to a pin (register fidelity only — `setInterruptFlag` only
  queues when the live enable bit is set, verified).
- USART0: clone bundled `usart0Config` — registers identical (0xC0–0xC6), vectors
  RX 0x32 / UDRE 0x34 / TX 0x36; `onByteTransmit` → host serial callback + the shared
  input pump (same wiring as Uno).
- USART1/2/3: same clone pattern with register blocks 0xC8–0xCE / 0xD0–0xD6 /
  0x130–0x136 and vectors 0x48–0x4C / 0x66–0x6A / 0x6C–0x70. Instantiated **without**
  `onByteTransmit` (TX bytes go nowhere; documented in a comment).
- SPI: clone `spiConfig` — registers identical (0x4C–0x4E), `spiInterrupt` → 0x30.
- TWI: clone `twiConfig` — registers identical (0xB8–0xBD), `twiInterrupt` → 0x4E
  (bundled 0x30).
- Watchdog: clone `watchdogConfig` — WDTCSR 0x60, MCUSR 0x54, `watchdogInterrupt` → 0x18.
- ADC: clone `adcConfig` — registers identical (0x78–0x7E), ADC vector → 0x3A;
  `numChannels: 16`, `muxInputMask: 0x3f`, `muxChannels` keys 0–7 + 32–39 all
  SingleEnded; `adcReferences` stays bundled. **Export `megaAdcConfig`** for task 10's
  shape test.
- EEPROM: clone `eepromConfig` — registers identical (0x3F–0x42),
  `eepromReadyInterrupt: 0x3C` (bundled 0x2C would land on Mega TIMER0_COMPB); wire
  `options?.eepromBackend ?? new EEPROMMemoryBackend(4096)` into `AVREEPROM` exactly as
  `chip.ts` does. The 4 KB size lives in the backend, not the config.
- Analog comparator: **not instantiated** in v1 (spec's assembly list omits it; vector
  0x38 unused).
- `setPin`/`getPin`/`onPinChange` via `megaPinMap`; invalid-pin message:
  `invalid pin ${pin} (Mega pins are 0-69)` (all 70 pins have ports — no ADC-only case).

**Keystone smoke test** (`test/chipMega.test.ts`), mirroring existing `chip.test.ts` /
`trace.test.ts` patterns:

1. **blink** (`compileSketch("examples/blink.ino", "mega2560")`): pin 13
   (LED_BUILTIN = PB7) toggles HIGH→LOW→HIGH within the first 3000 simulated ms;
   `getSimulatedMs()` within [4900, 5100] after `runForSimulatedMs(5000)` (mirror
   chip.test.ts:52). If the TIMER0_OVF vector (0x2E) or pc22Bits frames are wrong,
   `delay()` never returns and this fails.
2. **serial echo** (`examples/serial-echo.ino`): `writeSerialInput(Buffer.from("hi\n"))`
   before boot, run 100 ms, received contains "hi" (mirror chip.test.ts:58–76).

**Steps:**
- [ ] Write `test/chipMega.test.ts` (keystone smoke above).
- [ ] Run `npm run build && node --test test/chipMega.test.ts` → fails (no `chip` option /
  no `MegaChipImpl`).
- [ ] Implement `src/chipMega.ts` (assembly above) + `createChip` dispatch +
  `ChipOptions.chip`.
- [ ] Run keystone → pass; run `npm test` → full suite green.
- [ ] Commit: `chip: ATmega2560 implementation`.

## Task 9: PWM — D9 / TIMER2B

**Files:**
- Create: `test/fixtures/mega-pwm.ino`:
  ```cpp
  void setup() {
    pinMode(9, OUTPUT);
  }

  void loop() {
    analogWrite(9, 200);
    delay(10);
  }
  ```
  D9 = PH6 = TIMER2B (verified variant table). The vendored `analogWrite` sets COM2B1
  (TCCR2A 0x20, same bit on both chips) + OCR2B = 200; avr8js drives PH6 via
  `timerOverridePin` → pin trace/getPin works.
- Test: `test/mega-pwm.test.ts` (new) — mirror `test/pwm.test.ts` assertion style.

**Steps:**
- [ ] Write failing test: compile the fixture for `mega2560`, run a window of simulated
  ms, assert pin 9 shows both HIGH and LOW levels (PWM toggling via the compare-pin
  override).
- [ ] Run `npm run build && node --test test/mega-pwm.test.ts` → fails if task 8's
  timer2 wiring is wrong; fix task 8's config (not this file) if so.
- [ ] Run `npm test` → green.
- [ ] Commit: `test: mega PWM on D9/TIMER2B`.

## Task 10: ADC — A10 / MUX5

**Files:**
- Create: `test/fixtures/mega-adc.ino`:
  ```cpp
  void setup() {
    Serial.begin(9600);
    Serial.print("a0:");  Serial.println(analogRead(A0));
    Serial.print("a10:"); Serial.println(analogRead(A10));
  }

  void loop() {}
  ```
  A0 = D54 → channel 0; A10 = D64 → core does `pin -= 54` → channel 10 → MUX5 = 1
  (ADCSRB bit 3), ADMUX = 2 → avr8js decodes `(2 & 0x1f) | 0x20` = 34 →
  `muxChannels[34]` = SingleEnded channel 10. The core busy-polls ADSC; avr8js completes
  conversions (verified).
- Test: `test/mega-adc.test.ts` (new).

**Steps:**
- [ ] Write failing test, two parts:
  1. **Config shape** (the real MUX5 guard — an unknown channel would silently complete
     with 0): import the exported `megaAdcConfig`; assert `numChannels === 16`,
     `muxInputMask === 0x3f`, and `muxChannels` keys are exactly {0..7, 32..39}, all
     SingleEnded.
  2. **Behavioral**: compile the fixture for `mega2560`, run, assert serial output
     contains numeric lines for both `a0:` and `a10:` (conversion completes; no hang).
- [ ] Run `npm run build && node --test test/mega-adc.test.ts` → fails until the config
  export/wiring is correct.
- [ ] Run `npm test` → green.
- [ ] Commit: `test: mega ADC on A10/MUX5`.

## Task 11: interrupts — INT4 (D2) + INT0 (D21)

Proves both EICR paths (EICRB 0x6A / EICRA 0x69) and the portD/portE placement.
Fixture uses `digitalPinToInterrupt()` so the vendored core owns the API→INT mapping
(verified: attach 0 → INT4 = pin 2; attach 2 → INT0 = pin 21; spec lines 94–99).

**Files:**
- Create: `test/fixtures/mega-interrupts.ino`:
  ```cpp
  // Two INT paths: pin 2  -> INT4 (PE4, EICRB 0x6A)
  //                pin 21 -> INT0 (PD0, EICRA 0x69)
  const uint8_t PIN_A = 2;
  const uint8_t PIN_B = 21;

  volatile uint32_t countA = 0;
  volatile uint32_t countB = 0;

  void onA() { countA++; }
  void onB() { countB++; }

  void setup() {
    Serial.begin(9600);
    pinMode(PIN_A, INPUT);
    pinMode(PIN_B, INPUT);
    attachInterrupt(digitalPinToInterrupt(PIN_A), onA, FALLING);
    attachInterrupt(digitalPinToInterrupt(PIN_B), onB, FALLING);
  }

  void loop() {
    static uint32_t lastA = 0, lastB = 0;
    if (countA != lastA) { lastA = countA; Serial.print("A:"); Serial.println(countA); }
    if (countB != lastB) { lastB = countB; Serial.print("B:"); Serial.println(countB); }
    delay(10);
  }
  ```
- Test: `test/mega-interrupt.test.ts` (new) — mirror the `test/interrupt.test.ts` edge
  pattern (avr8js does not model pullup HIGH, so edges are set HIGH→LOW explicitly).

**Steps:**
- [ ] Write failing test:
  1. Run 500 ms → no `A:`/`B:` output.
  2. `setPin(2, HIGH)` → `setPin(2, LOW)` → run 500 ms → output contains `A:1`, and no
     `B:` line yet (no cross-fire).
  3. `setPin(21, HIGH)` → `setPin(21, LOW)` → run 500 ms → output contains `B:1`.
- [ ] Run `npm run build && node --test test/mega-interrupt.test.ts` → fails until task
  8's INT wiring is correct; fix there if needed.
- [ ] Run `npm test` → green.
- [ ] Commit: `test: mega interrupts (INT4 + INT0)`.

## Task 12: EEPROM — 4 KB chip round-trip

Backend sizing + file persistence is covered by task 5; this proves the chip wiring
(register addresses 0x3F–0x42 + the `eepromReadyInterrupt: 0x3C` clone) at 4 KB.
Address 4000 = 0x0FA0 exercises EEARH (0x42); avr8js composes
`(EEARH << 8) | EEARL` (verified).

**Files:**
- Create: `test/fixtures/mega-eeprom.ino`:
  ```cpp
  #include <EEPROM.h>

  void setup() {
    Serial.begin(9600);
    EEPROM.update(4000, 0xA5);
    Serial.print("eeprom:");
    Serial.println(EEPROM.read(4000));
  }

  void loop() {}
  ```
- Test: `test/mega-eeprom.test.ts` (new).

**Steps:**
- [ ] Write failing test: `createChip({ chip: "mega2560", eepromBackend: new
  EEPROMMemoryBackend(4096) })`, load the fixture hex, run → output contains
  `eeprom:165` (0xA5).
- [ ] Run `npm run build && node --test test/mega-eeprom.test.ts` → fails until task 8's
  EEPROM wiring is correct; fix there if needed.
- [ ] Run `npm test` → green.
- [ ] Commit: `test: mega EEPROM 4 KB round-trip`.

## Task 13: CLI — `--chip` flag

**Files:**
- Modify: `src/cli.ts`:
  - `ParsedArgs` gains `chip: ChipName` (default `"uno"`).
  - `--chip <uno|mega2560>` flag in `parseArgs`; invalid value → error naming the valid
    values.
  - Pin validation: `parseArgs` currently validates inline (~lines 97–116) before the chip
    is known — restructure to collect pins in the loop and validate after parsing the
    chip (per-chip max: 13 vs 69). The **Uno message stays byte-identical**:
    `pin "${trimmed}" out of range (use D0-D13 as 0-13; analog-pin tracing is not
    supported in v1)`. Mega's message names 0–69 in the same shape.
  - `runSketch` (~lines 208–335): pass the chip to `compileSketch`, `createChip`, the
    EEPROM backend size (1024 / 4096), and the usage sizing (262144/8192 for Mega).
  - `printHelp`: the "ATmega328P (16 MHz)" line (~183) describes both chips; document
    `--chip` and the per-chip pin ranges.
- Test: `test/cli.test.ts` — extend; `test/cli-e2e.test.ts` — extend.

**Steps:**
- [ ] Write failing tests in `test/cli.test.ts`: `--chip` default/explicit/invalid value;
    `--pins 69` OK with `--chip mega2560`; `--pins 70` rejected naming 0–69; `--pins 14`
    with Uno rejected with the exact Uno message (byte-identical assertion).
- [ ] Run `npm run build && node --test test/cli.test.ts` → fails.
- [ ] Implement parseArgs changes + runSketch wiring + help text.
- [ ] Extend `test/cli-e2e.test.ts`: `compile examples/blink.ino --chip mega2560`
    produces a HEX file; `run examples/blink.ino --chip mega2560 --duration 2 --pins 13`
    exits 0 and the usage banner shows `/262144` and `/8192`.
- [ ] Run `npm test` → green.
- [ ] Commit: `cli: --chip flag with per-chip pin ranges`.

## Task 14: docs — vendor NOTICE/VERSION + README

**Files:**
- Modify: `vendor/arduino-core/NOTICE` and `vendor/arduino-core/VERSION` — the current
  text claims "variants/standard only", which is stale (all 11 variants are present,
  including `mega`). `README.md` — currently says "ATmega328P"; document `--chip
  mega2560`, the per-chip pin ranges (0–13 / 0–69), and the v1 serial scope (Serial0
  host-wired; Serial1–3 simulated only).
- Test: none (docs).

**Steps:**
- [ ] Update the stale subset claims in NOTICE/VERSION.
- [ ] Update README (chip table or a short "Mega" section; keep existing wording where
  still true).
- [ ] Commit by path: `docs: vendor NOTICE + README for mega support`.