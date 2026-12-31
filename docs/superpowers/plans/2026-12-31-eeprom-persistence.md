# EEPROM Persistence Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the emulated ATmega328P's EEPROM non-volatile across `ardusim run` invocations: `run foo.ino` loads `foo.eeprom` beside the sketch when it exists and saves at graceful exit, so a settings-saving sketch sees its writes after a restart — exactly like physical hardware. A first run with no state file behaves byte-for-byte as today (blank, all `0xff`), and `--fresh-eeprom` gives a pure scratch run with zero side effects. Along the way, vendor the official (header-only) Arduino EEPROM library from the pinned 1.8.8 release so the idiomatic `#include <EEPROM.h>` compiles — today no EEPROM library exists in the tree at all, and the chip's `AVREEPROM` peripheral has never been exercised by a test or sketch.

**Architecture:** `src/eepromFile.ts` defines `FileEEPROMBackend` — it composes avr8js's `EEPROMMemoryBackend` (so write/erase/blank semantics stay byte-identical), loading the 1024-byte state file at construction and exposing `save()`. A new optional seam, `createChip(options?: ChipOptions)` with `ChipOptions.eepromBackend?: EEPROMBackend`, lets the CLI inject it; the chip module itself gains no filesystem code. The CLI owns the path (`<sketch-dir>/<basename>.eeprom`), applies the save rule (save unless the file never existed and memory is still blank), and slots the save in just before `flushAndExit(0)`, where both the `--duration` end and the Ctrl-C path converge.

**Tech Stack:** TypeScript (ESM, NodeNext, strict), Node ≥ 26, avr8js 0.21.2 (`EEPROMBackend`, `EEPROMMemoryBackend`, `AVREEPROM`), avr-gcc against the vendored Arduino core plus the newly vendored header-only EEPROM library; tests run from `dist/` via `node --test`.

**Spec:** `docs/superpowers/specs/2026-12-31-eeprom-persistence-design.md` — plus the partner's 2026-12-31 amendment: vendor `libraries/EEPROM` from the same pinned release (their Option B), which amends the spec's "no changes to the vendored core" non-goal. The spike evidence that motivated it: `<avr/eeprom.h>` round-trips correctly through the emulated `AVREEPROM`, but nothing in the tree could `#include <EEPROM.h>`.

## Global Constraints

- Node ≥ 26; TypeScript strict, ESM NodeNext; `npm run build` = tsc (src → dist); `npm test` = build + `node --test test/`.
- tsconfig compiles only `src/` — test files are plain TS executed directly by Node; they import built code from `../dist/*.js`.
- The chip module (`src/chip.ts`) gains no filesystem imports: all fs I/O lives in `src/eepromFile.ts` and `src/cli.ts` (spec goal 5). avr8js is untouched.
- The vendored core gains exactly one file — `libraries/EEPROM/src/EEPROM.h` from the same pinned 1.8.8 release (header-only; this release ships no `EEPROM.cpp` — `static EEPROMClass EEPROM;` lives in the header). NOTICE/VERSION/README provenance lines update with it; VERSION is a build-cache input, so every sketch recompiles once when it lands.
- Write/erase semantics stay byte-identical: `FileEEPROMBackend` delegates to `EEPROMMemoryBackend` (AND-on-write, 0xff fill, 0xff erase), never reimplements it.
- Default-on, sketch-keyed: state lives at `<sketch-dir>/<basename>.eeprom`, raw 1024 bytes, one per EEPROM address, no header. Persistence itself has no opt-in flag; `--fresh-eeprom` is the opt-out (blank + never save).
- Save rule: at graceful exit, save *unless* the file never existed and memory is all `0xff` — EEPROM-free sketches (every current example and test) leave zero files behind.
- No crash-resilient save (`kill -9` loses writes since the last save), no locking for concurrent runs (last save wins) — documented limitations, not v1 problems to fix.
- Commit messages: short imperative, matching repo history (e.g. "cli: feed typed stdin to the sketch's serial input while running").
- Version bump 0.2.0 → 0.3.0 lands as its own commit touching `src/version.ts`, `package.json`, `package-lock.json` (message: "bump version to 0.3.0", matching the 0.2.0 bump commit).

## Review Focus

The failure modes most likely to bite a user, and the test that pins each:

1. **First run of any sketch, no state file** — must behave exactly as today (blank EEPROM, all `0xff`) and must not create a file unless the sketch writes. → Task 2's missing-file unit test + Task 3's blink-invisibility e2e.
2. **Second run of the same sketch** — run-1's writes must be visible (`boot 1` → `boot 2`), like real non-volatile storage. → Task 3's persistence e2e.
3. **`--fresh-eeprom`** — blank EEPROM and zero side effects: no file created, no file overwritten. → Task 3's fresh e2e (asserts `boot 1` and no file).
4. **Hand-edited or corrupt state file** — short file pads with `0xff`, long file uses the first 1024 bytes; construction never crashes and never creates the file. → Task 2's padding/truncation/missing-file unit tests.
5. **Ctrl-C mid-run** — the save slot sits on the convergent exit path, so state written before the interrupt is saved; the exit-0 contract is unchanged. → Task 3's SIGINT e2e + the existing SIGINT pin staying green.
6. **Chip seam regression** — `createChip()` with no options must be byte-for-byte today's behavior (default in-memory backend), and an injected backend must feed real EEPROM reads. → All existing chip tests staying green + Task 2's chip-level "boot 42" test.

Note (no test): concurrent runs on one sketch — last save wins, no locking (documented limitation); `kill -9` mid-run loses writes since the last save (accepted for v1; the spec's non-goal).

---

### Task 1: Vendor the EEPROM library and wire it into compiles (fixture + compile test)

**Files:**
- Create: `test/fixtures/eeprom-boot-counter.ino`
- Test: `test/compile.test.ts` (append)
- Create: `vendor/arduino-core/libraries/EEPROM/src/EEPROM.h`
- Modify: `src/compile.ts`, `vendor/arduino-core/NOTICE`, `vendor/arduino-core/VERSION`, `README.md`

**Interfaces:**
- Produces: `#include <EEPROM.h>` resolves in every sketch `compileSketch` compiles, exposing the official `EEPROMClass` (`read`/`write`/`update`/`[]`/`get`/`put`) over avr-libc's `eeprom_*` calls — the same calls the emulated `AVREEPROM` already serves. `ardusim compile` behavior is unchanged (it still just compiles and prints the hex path).
- Consumes: nothing new at runtime; one extra `-I` flag in the compile pipeline.

- [ ] **Step 1: Create the fixture `test/fixtures/eeprom-boot-counter.ino`** — exact content (Tasks 2 and 3 reuse this sketch; it lives in `test/fixtures` so no `.eeprom` state file ever lands in `examples/`):

```cpp
// Counts boots: each run increments EEPROM address 0 and prints the count.
// A blank EEPROM (all 0xff) reads back as 0, so the first run prints
// "boot 1" and every later run increments — state that survives restarts.
#include <EEPROM.h>

void setup() {
  Serial.begin(9600);
  uint8_t count = EEPROM.read(0);
  if (count == 0xFF) count = 0;
  count++;
  EEPROM.update(0, count);
  Serial.print("boot ");
  Serial.println(count);
}

void loop() {}
```

- [ ] **Step 2: Append the failing compile test** — append to `test/compile.test.ts` (all needed imports are already at the top of the file):

```ts
// The vendored EEPROM library (header-only, from the same pinned 1.8.8
// release) must resolve via #include <EEPROM.h> — the idiomatic header
// every Arduino programmer reaches for.
test("compiles a sketch using the vendored EEPROM library", () => {
  const result = compileSketch("test/fixtures/eeprom-boot-counter.ino");
  assert.ok(existsSync(result.hexPath), `hex missing at ${result.hexPath}`);
});
```

- [ ] **Step 3: Run the test to verify it fails**

Run: `npm run build && node --test test/compile.test.ts`
Expected: the new test FAILS — avr-gcc reports `fatal error: EEPROM.h: No such file or directory` (surfaced verbatim through compileSketch's throw). The existing compile tests still PASS.

- [ ] **Step 4: Vendor the EEPROM library** — create `vendor/arduino-core/libraries/EEPROM/src/EEPROM.h` with the exact content below (upstream blob at the pinned 1.8.8 commit, fetched 2026-12-31; header-only — this release ships no `EEPROM.cpp`). After writing, verify byte-exactness:

```
shasum -a 256 vendor/arduino-core/libraries/EEPROM/src/EEPROM.h
# 9f1c31da3792ce1a639a92a95eba78cf7a418cbe3035003730818ca61f714da3
wc -lc vendor/arduino-core/libraries/EEPROM/src/EEPROM.h
#      146     5457
```
```cpp
/*
  EEPROM.h - EEPROM library
  Original Copyright (c) 2006 David A. Mellis.  All right reserved.
  New version by Christopher Andrews 2015.

  This library is free software; you can redistribute it and/or
  modify it under the terms of the GNU Lesser General Public
  License as published by the Free Software Foundation; either
  version 2.1 of the License, or (at your option) any later version.

  This library is distributed in the hope that it will be useful,
  but WITHOUT ANY WARRANTY; without even the implied warranty of
  MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the GNU
  Lesser General Public License for more details.

  You should have received a copy of the GNU Lesser General Public
  License along with this library; if not, write to the Free Software
  Foundation, Inc., 51 Franklin St, Fifth Floor, Boston, MA  02110-1301  USA
*/

#ifndef EEPROM_h
#define EEPROM_h

#include <inttypes.h>
#include <avr/eeprom.h>
#include <avr/io.h>

/***
    EERef class.
    
    This object references an EEPROM cell.
    Its purpose is to mimic a typical byte of RAM, however its storage is the EEPROM.
    This class has an overhead of two bytes, similar to storing a pointer to an EEPROM cell.
***/

struct EERef{

    EERef( const int index )
        : index( index )                 {}
    
    //Access/read members.
    uint8_t operator*() const            { return eeprom_read_byte( (uint8_t*) index ); }
    operator uint8_t() const             { return **this; }
    
    //Assignment/write members.
    EERef &operator=( const EERef &ref ) { return *this = *ref; }
    EERef &operator=( uint8_t in )       { return eeprom_write_byte( (uint8_t*) index, in ), *this;  }
    EERef &operator +=( uint8_t in )     { return *this = **this + in; }
    EERef &operator -=( uint8_t in )     { return *this = **this - in; }
    EERef &operator *=( uint8_t in )     { return *this = **this * in; }
    EERef &operator /=( uint8_t in )     { return *this = **this / in; }
    EERef &operator ^=( uint8_t in )     { return *this = **this ^ in; }
    EERef &operator %=( uint8_t in )     { return *this = **this % in; }
    EERef &operator &=( uint8_t in )     { return *this = **this & in; }
    EERef &operator |=( uint8_t in )     { return *this = **this | in; }
    EERef &operator <<=( uint8_t in )    { return *this = **this << in; }
    EERef &operator >>=( uint8_t in )    { return *this = **this >> in; }
    
    EERef &update( uint8_t in )          { return  in != *this ? *this = in : *this; }
    
    /** Prefix increment/decrement **/
    EERef& operator++()                  { return *this += 1; }
    EERef& operator--()                  { return *this -= 1; }
    
    /** Postfix increment/decrement **/
    uint8_t operator++ (int){ 
        uint8_t ret = **this;
        return ++(*this), ret;
    }

    uint8_t operator-- (int){ 
        uint8_t ret = **this;
        return --(*this), ret;
    }
    
    int index; //Index of current EEPROM cell.
};

/***
    EEPtr class.
    
    This object is a bidirectional pointer to EEPROM cells represented by EERef objects.
    Just like a normal pointer type, this can be dereferenced and repositioned using 
    increment/decrement operators.
***/

struct EEPtr{

    EEPtr( const int index )
        : index( index )                {}
        
    operator int() const                { return index; }
    EEPtr &operator=( int in )          { return index = in, *this; }
    
    //Iterator functionality.
    bool operator!=( const EEPtr &ptr ) { return index != ptr.index; }
    EERef operator*()                   { return index; }
    
    /** Prefix & Postfix increment/decrement **/
    EEPtr& operator++()                 { return ++index, *this; }
    EEPtr& operator--()                 { return --index, *this; }
    EEPtr operator++ (int)              { return index++; }
    EEPtr operator-- (int)              { return index--; }

    int index; //Index of current EEPROM cell.
};

/***
    EEPROMClass class.
    
    This object represents the entire EEPROM space.
    It wraps the functionality of EEPtr and EERef into a basic interface.
    This class is also 100% backwards compatible with earlier Arduino core releases.
***/

struct EEPROMClass{

    //Basic user access methods.
    EERef operator[]( const int idx )    { return idx; }
    uint8_t read( int idx )              { return EERef( idx ); }
    void write( int idx, uint8_t val )   { (EERef( idx )) = val; }
    void update( int idx, uint8_t val )  { EERef( idx ).update( val ); }
    
    //STL and C++11 iteration capability.
    EEPtr begin()                        { return 0x00; }
    EEPtr end()                          { return length(); } //Standards requires this to be the item after the last valid entry. The returned pointer is invalid.
    uint16_t length()                    { return E2END + 1; }
    
    //Functionality to 'get' and 'put' objects to and from EEPROM.
    template< typename T > T &get( int idx, T &t ){
        EEPtr e = idx;
        uint8_t *ptr = (uint8_t*) &t;
        for( int count = sizeof(T) ; count ; --count, ++e )  *ptr++ = *e;
        return t;
    }
    
    template< typename T > const T &put( int idx, const T &t ){
        EEPtr e = idx;
        const uint8_t *ptr = (const uint8_t*) &t;
        for( int count = sizeof(T) ; count ; --count, ++e )  (*e).update( *ptr++ );
        return t;
    }
};

static EEPROMClass EEPROM;
#endif
```

- [ ] **Step 5: Wire the include path into `src/compile.ts`** — two exact edits:

1. After the `VARIANT_DIR` constant, add:

```ts
const EEPROM_LIB_DIR = join(ROOT, "vendor", "arduino-core", "libraries", "EEPROM", "src");
```

2. In the `args` array, after `` `-I${VARIANT_DIR}`, `` add `` `-I${EEPROM_LIB_DIR}`, `` so the include flags read:

```ts
    `-I${CORE_DIR}`,
    `-I${VARIANT_DIR}`,
    `-I${EEPROM_LIB_DIR}`,
    `-I${dir}`,
```

- [ ] **Step 6: Update the provenance records** — three exact edits:

1. `vendor/arduino-core/NOTICE` — the Subset line:

```
  Subset:  cores/arduino and variants/standard only
```

becomes:

```
  Subset:  cores/arduino, variants/standard, and libraries/EEPROM/src only
```

2. `vendor/arduino-core/VERSION` — the included line:

```
included: cores/arduino + variants/standard only (ardusim vendored subset)
```

becomes:

```
included: cores/arduino + variants/standard + libraries/EEPROM/src only (ardusim vendored subset)
```

Note: the VERSION file's contents are a build-cache input — every sketch recompiles once after this edit lands (one-time, by design; `build/` is gitignored).

3. `README.md` Licenses section — the subset line:

```
  subset `cores/arduino` + `variants/standard` (see
```

becomes:

```
  subset `cores/arduino` + `variants/standard` + `libraries/EEPROM/src` (see
```

- [ ] **Step 7: Run the tests to verify they pass**

Run: `npm run build && node --test test/compile.test.ts`
Expected: ALL compile tests PASS (the fixture compiles `-Wall`-clean; the one-time full rebuild from the VERSION change happens here).

- [ ] **Step 8: Commit**

```bash
git add test/fixtures/eeprom-boot-counter.ino test/compile.test.ts \
  vendor/arduino-core/libraries/EEPROM/src/EEPROM.h src/compile.ts \
  vendor/arduino-core/NOTICE vendor/arduino-core/VERSION README.md
git commit -m "vendor: add the official EEPROM library and wire it into compiles"
```

---

### Task 2: FileEEPROMBackend and the createChip seam (unit + chip-level tests)

**Files:**
- Create: `src/eepromFile.ts`
- Create: `test/eepromFile.test.ts`
- Modify: `src/chip.ts`
- Test: `test/chip.test.ts` (append; its import block grows)

**Interfaces:**
- Produces: `FileEEPROMBackend(path: string)` implementing avr8js `EEPROMBackend` — `readMemory`/`writeMemory`/`eraseMemory` delegate to a composed `EEPROMMemoryBackend` (semantics byte-identical), plus `fileExisted: boolean`, `isBlank(): boolean`, `save(): void`. `createChip(options?: ChipOptions)` with `ChipOptions.eepromBackend?: EEPROMBackend`; `EEPROM_BYTES` exported from `src/chip.ts`.
- Consumes: avr8js `EEPROMMemoryBackend` (`memory: Uint8Array` filled `0xff`; AND-on-write; 0xff erase); `readFileSync`/`writeFileSync`/`existsSync` from `node:fs` (the only fs imports in this module).

- [ ] **Step 1: Append the chip-level seam test** — extend the import block of `test/chip.test.ts` to exactly:

```ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compileSketch } from "../dist/compile.js";
import { createChip, EEPROM_BYTES } from "../dist/chip.js";
import { FileEEPROMBackend } from "../dist/eepromFile.js";
```

then append the test (follows the file's existing `compileSketch` + `createChip` pattern):

```ts
// EEPROM seam: createChip({ eepromBackend }) must wire the injected backend
// into AVREEPROM, so a sketch's EEPROM reads reflect the state file's
// contents. The fixture counts boots: a stored 41 at address 0 must print
// "boot 42" (41 + 1) — proving load-then-use, not just construction.
test("chip: createChip with a FileEEPROMBackend reads the file's EEPROM contents", () => {
  const dir = mkdtempSync(join(tmpdir(), "ardusim-chip-eeprom-"));
  const eepromPath = join(dir, "sketch.eeprom");
  try {
    const image = new Uint8Array(EEPROM_BYTES).fill(0xff);
    image[0] = 41;
    writeFileSync(eepromPath, image);

    const chip = createChip({ eepromBackend: new FileEEPROMBackend(eepromPath) });
    const hexPath = compileSketch("test/fixtures/eeprom-boot-counter.ino").hexPath;
    chip.loadHex(readFileSync(hexPath, "utf8"));

    let out = "";
    chip.onSerialData((text) => {
      out += text;
    });
    chip.runForSimulatedMs(100);

    assert.ok(
      out.includes("boot 42"),
      `expected "boot 42" (stored 41 + 1), got ${JSON.stringify(out)}`,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
```
- [ ] **Step 2: Write the failing backend tests** — create `test/eepromFile.test.ts` with exactly:

```ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileEEPROMBackend } from "../dist/eepromFile.js";
import { EEPROM_BYTES } from "../dist/chip.js";

// File-backed EEPROM: the state file is raw bytes, one per EEPROM address.
// Missing file = blank (all 0xff); short file pads with 0xff; long file uses
// the first 1024 bytes. Saves write exactly EEPROM_BYTES bytes.

test("eepromFile: missing file loads blank and is not created by construction", () => {
  const dir = mkdtempSync(join(tmpdir(), "ardusim-eeprom-"));
  const path = join(dir, "absent.eeprom");
  try {
    const backend = new FileEEPROMBackend(path);
    assert.equal(backend.fileExisted, false);
    assert.ok(backend.isBlank());
    assert.equal(backend.readMemory(0), 0xff);
    assert.equal(backend.readMemory(EEPROM_BYTES - 1), 0xff);
    assert.equal(existsSync(path), false, "construction must not create the file");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("eepromFile: save/load round-trip preserves writes and erases", () => {
  const dir = mkdtempSync(join(tmpdir(), "ardusim-eeprom-"));
  const path = join(dir, "state.eeprom");
  try {
    const backend = new FileEEPROMBackend(path);
    backend.writeMemory(7, 0xab);
    backend.writeMemory(300, 0x12);
    backend.eraseMemory(300); // erase semantics: the cell returns to 0xff
    backend.save();

    const reloaded = new FileEEPROMBackend(path);
    assert.equal(reloaded.fileExisted, true);
    assert.equal(reloaded.readMemory(7), 0xab);
    assert.equal(reloaded.readMemory(300), 0xff);
    assert.ok(!reloaded.isBlank());
    assert.equal(
      readFileSync(path).length,
      EEPROM_BYTES,
      "save writes exactly EEPROM_BYTES bytes"
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("eepromFile: a short file pads the remainder with 0xff", () => {
  const dir = mkdtempSync(join(tmpdir(), "ardusim-eeprom-"));
  const path = join(dir, "short.eeprom");
  try {
    writeFileSync(path, Uint8Array.from([0x01, 0x02, 0x03]));
    const backend = new FileEEPROMBackend(path);
    assert.equal(backend.fileExisted, true);
    assert.equal(backend.readMemory(0), 0x01);
    assert.equal(backend.readMemory(2), 0x03);
    assert.equal(backend.readMemory(3), 0xff);
    assert.equal(backend.readMemory(EEPROM_BYTES - 1), 0xff);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("eepromFile: a long file uses the first EEPROM_BYTES bytes", () => {
  const dir = mkdtempSync(join(tmpdir(), "ardusim-eeprom-"));
  const path = join(dir, "long.eeprom");
  try {
    const long = new Uint8Array(2000).fill(0x5a);
    long[5] = 0x21;
    writeFileSync(path, long);
    const backend = new FileEEPROMBackend(path);
    assert.equal(backend.readMemory(5), 0x21);
    assert.equal(backend.readMemory(EEPROM_BYTES - 1), 0x5a);
    // A save from this backend writes exactly the EEPROM window, not the file.
    backend.save();
    assert.equal(readFileSync(path).length, EEPROM_BYTES);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
```
- [ ] **Step 3: Run the tests to verify they fail**

Run: `npm run build && node --test test/eepromFile.test.ts test/chip.test.ts`
Expected: all four eepromFile tests FAIL (`dist/eepromFile.js` does not exist yet); the new chip test FAILS (default blank EEPROM → the sketch prints `boot 1`, not `boot 42`); the existing chip tests still PASS.

- [ ] **Step 4: Create `src/eepromFile.ts`** — exact content:

```ts
/**
 * File-backed EEPROM: the chip's 1 KB EEPROM as a file beside the sketch.
 *
 * Composes avr8js's EEPROMMemoryBackend rather than reimplementing it, so
 * write/erase semantics (AND-on-write, 0xff fill, 0xff erase) and the blank
 * slate stay byte-identical to an in-memory chip. The file is raw bytes —
 * one per EEPROM address, no header:
 *   - missing file  -> blank (all 0xff, today's behavior)
 *   - short file    -> remainder pads with 0xff
 *   - long file     -> first EEPROM_BYTES bytes are used
 *
 * The chip module stays free of filesystem code by design: the CLI
 * constructs this and passes it through createChip({ eepromBackend }).
 */

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { EEPROMMemoryBackend, type EEPROMBackend } from "avr8js";
import { EEPROM_BYTES } from "./chip.js";

export class FileEEPROMBackend implements EEPROMBackend {
  private readonly inner: EEPROMMemoryBackend;
  private readonly path: string;

  /** Whether the state file existed when this backend was constructed. */
  readonly fileExisted: boolean;

  constructor(path: string) {
    this.path = path;
    // Blank slate: EEPROMMemoryBackend fills memory with 0xff.
    this.inner = new EEPROMMemoryBackend(EEPROM_BYTES);
    this.fileExisted = existsSync(path);
    if (this.fileExisted) {
      const raw = readFileSync(path);
      // Short files pad (the remainder stays 0xff); long files truncate to
      // the first EEPROM_BYTES bytes.
      this.inner.memory.set(raw.subarray(0, Math.min(raw.length, EEPROM_BYTES)));
    }
  }

  readMemory(addr: number): number {
    return this.inner.readMemory(addr);
  }

  writeMemory(addr: number, value: number): void {
    this.inner.writeMemory(addr, value);
  }

  eraseMemory(addr: number): void {
    this.inner.eraseMemory(addr);
  }

  /** True when every EEPROM cell still holds the erased value 0xff. */
  isBlank(): boolean {
    return this.inner.memory.every((byte) => byte === 0xff);
  }

  /** Write the current EEPROM contents to the state file. */
  save(): void {
    writeFileSync(this.path, this.inner.memory);
  }
}
```

- [ ] **Step 5: Edit `src/chip.ts`** — five exact edits:

1. Export the size constant:

```ts
const EEPROM_BYTES = 1024; // 328P EEPROM
```

becomes:

```ts
export const EEPROM_BYTES = 1024; // 328P EEPROM
```

2. Import the backend type — in the `avr8js` import block, between `AVREEPROM,` and `EEPROMMemoryBackend,`:

```ts
  AVREEPROM,
  type EEPROMBackend,
  EEPROMMemoryBackend,
```

3. Give `ChipImpl` the options parameter:

```ts
  constructor() {
```

becomes:

```ts
  constructor(options?: ChipOptions) {
```

4. Wire the injected backend into `AVREEPROM` (replacing the line that builds the default in-memory backend; keep the existing comment above it — it is now accurate):

```ts
    this.eeprom = new AVREEPROM(this.cpu, new EEPROMMemoryBackend(EEPROM_BYTES), eepromConfig);
```

becomes:

```ts
    this.eeprom = new AVREEPROM(
      this.cpu,
      options?.eepromBackend ?? new EEPROMMemoryBackend(EEPROM_BYTES),
      eepromConfig
    );
```

5. Add the options type and widen `createChip` (at the end of the file, replacing the current two-line function):

```ts
export function createChip(): Chip {
  return new ChipImpl();
}
```

becomes:

```ts
export interface ChipOptions {
  eepromBackend?: EEPROMBackend; // injected EEPROM storage (e.g. file-backed)
}

export function createChip(options?: ChipOptions): Chip {
  return new ChipImpl(options);
}
```

- [ ] **Step 6: Run the tests to verify they pass**

Run: `npm run build && node --test test/eepromFile.test.ts test/chip.test.ts`
Expected: ALL tests in both files PASS.

- [ ] **Step 7: Commit**

```bash
git add src/eepromFile.ts src/chip.ts test/eepromFile.test.ts test/chip.test.ts
git commit -m "chip: file-backed EEPROM backend with a createChip options seam"
```
---

### Task 3: CLI wiring — load, save rule, --fresh-eeprom (parseArgs + e2e tests, help, README, gitignore)

**Files:**
- Modify: `src/cli.ts`
- Test: `test/cli.test.ts` (append), `test/cli-e2e.test.ts` (append; its import block grows)
- Modify: `README.md`, `.gitignore`

**Interfaces:**
- Consumes: `FileEEPROMBackend` and `createChip(options)` from Task 2.
- Produces: user-facing behavior — `ardusim run foo.ino` persists EEPROM in `foo.eeprom` beside the sketch; `--fresh-eeprom` runs blank with zero side effects. `ParsedArgs.freshEeprom: boolean`.

- [ ] **Step 1: Write the failing parseArgs tests** — append to `test/cli.test.ts`:

```ts
// --fresh-eeprom is a boolean flag (like --realtime): no value, anywhere in
// the argument list.
test("parseArgs: run with --fresh-eeprom", () => {
  const args = parseArgs([
    "run",
    "examples/blink.ino",
    "--duration",
    "3",
    "--fresh-eeprom",
  ]);
  assert.equal(args.command, "run");
  assert.equal(args.freshEeprom, true);
  assert.equal(args.durationSec, 3);
});

test("parseArgs: freshEeprom defaults to false", () => {
  const args = parseArgs(["run", "examples/blink.ino"]);
  assert.equal(args.freshEeprom, false);
});
```

- [ ] **Step 2: Run to verify they fail**

Run: `npm run build && node --test test/cli.test.ts`
Expected: both new tests FAIL — `args.freshEeprom` is `undefined` (parseArgs doesn't know the flag yet; test files aren't type-checked, Node strips types).

- [ ] **Step 3: Add the flag to `parseArgs`** — five exact edits in `src/cli.ts`:

1. `ParsedArgs` interface — after `realtime: boolean;`:

```ts
  freshEeprom: boolean;
```

2. After `let realtime = false;`:

```ts
  let freshEeprom = false;
```

3. The help early-return must carry the new field (TS strict — all ParsedArgs fields are required):

```ts
    return { command: "help", realtime: false, freshEeprom: false };
```

4. In the flag loop, after the `--realtime` block:

```ts
    if (arg === "--fresh-eeprom") {
      freshEeprom = true;
      i += 1;
      continue;
    }
```

5. The final return:

```ts
  return { command, sketch, durationSec, pins, realtime, freshEeprom };
```

- [ ] **Step 4: Run to verify they pass**

Run: `npm run build && node --test test/cli.test.ts`
Expected: ALL tests in the file PASS (including the pre-existing parseArgs pins).
- [ ] **Step 5: Write the failing e2e tests** — extend the import block of `test/cli-e2e.test.ts` to exactly:

```ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { compileSketch } from "../dist/compile.js";
```

then append the four tests (they follow the file's spawn pattern; each EEPROM test works in an `mkdtemp` dir so no `.eeprom` file ever lands in the repo tree):

```ts
// EEPROM persistence: the boot-counter fixture increments EEPROM address 0
// each run and prints the count. Run 1 (blank EEPROM) prints "boot 1" and
// creates the state file; run 2 must print "boot 2" — the write survived
// across invocations, like real non-volatile hardware.
test("e2e: EEPROM writes persist across two runs of the same sketch", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ardusim-e2e-eeprom-"));
  const sketch = join(dir, "boot-counter.ino");
  writeFileSync(sketch, readFileSync("test/fixtures/eeprom-boot-counter.ino"));
  compileSketch(sketch); // warm the hex cache
  try {
    const first = await runCli(["run", sketch, "--duration", "1"]);
    assert.ok(first.stdout.includes("boot 1"), `run 1: ${JSON.stringify(first.stdout)}`);
    assert.ok(
      existsSync(join(dir, "boot-counter.eeprom")),
      "run 1 must create the state file"
    );

    const second = await runCli(["run", sketch, "--duration", "1"]);
    assert.ok(second.stdout.includes("boot 2"), `run 2: ${JSON.stringify(second.stdout)}`);
    assert.equal(second.code, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("e2e: --fresh-eeprom starts blank and leaves no file behind", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ardusim-e2e-fresh-"));
  const sketch = join(dir, "boot-counter.ino");
  writeFileSync(sketch, readFileSync("test/fixtures/eeprom-boot-counter.ino"));
  compileSketch(sketch); // warm the hex cache
  try {
    const res = await runCli(["run", sketch, "--duration", "1", "--fresh-eeprom"]);
    assert.ok(res.stdout.includes("boot 1"), `fresh run: ${JSON.stringify(res.stdout)}`);
    assert.equal(res.code, 0);
    assert.ok(
      !existsSync(join(dir, "boot-counter.eeprom")),
      "--fresh-eeprom must not save anything"
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// Invisibility rule: a sketch that never touches EEPROM must leave no
// .eeprom file beside it — the feature stays invisible until used.
test("e2e: running an EEPROM-free sketch creates no state file", async () => {
  compileSketch("examples/blink.ino"); // warm the hex cache
  const res = await runCli(["run", "examples/blink.ino", "--duration", "1"]);
  assert.equal(res.code, 0);
  assert.ok(
    !existsSync("examples/blink.eeprom"),
    "blink must not leave an EEPROM state file behind"
  );
});

// Ctrl-C mid-run: the save slot sits on the exit path both --duration and
// SIGINT converge on, so state written in setup() (milliseconds into the
// run) is saved on interrupt. Mirrors the existing SIGINT test's kill/guard
// pattern.
test("e2e: Ctrl-C saves EEPROM state", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ardusim-e2e-sigint-"));
  const sketch = join(dir, "boot-counter.ino");
  writeFileSync(sketch, readFileSync("test/fixtures/eeprom-boot-counter.ino"));
  compileSketch(sketch); // warm the hex cache
  const statePath = join(dir, "boot-counter.eeprom");
  const child = spawn(process.execPath, [cliPath, "run", sketch]);
  let stdout = "";
  child.stdout!.setEncoding("utf8");
  child.stdout!.on("data", (chunk) => {
    stdout += chunk;
  });
  const closed = new Promise<number | null>((resolve) => child.on("close", resolve));
  const killer = setTimeout(() => child.kill("SIGINT"), 300);
  let guardId: NodeJS.Timeout | undefined;
  const guard = new Promise<never>((_, reject) => {
    guardId = setTimeout(() => reject(new Error("CLI did not exit within 2 s of SIGINT")), 2000);
  });
  try {
    const code = await Promise.race([closed, guard]);
    assert.equal(code, 0, "SIGINT must still exit 0");
    assert.ok(stdout.includes("boot 1"), `SIGINT run: ${JSON.stringify(stdout)}`);
    assert.ok(existsSync(statePath), "SIGINT must save EEPROM state");
    clearTimeout(killer);
    clearTimeout(guardId);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
```

- [ ] **Step 6: Run to see which fail**

Run: `npm run build && node --test test/cli-e2e.test.ts`
Expected: the persistence, fresh, and SIGINT tests FAIL (no persistence today; `--fresh-eeprom` is rejected as an unknown flag — `error: unknown flag`, exit 1). The invisibility test PASSes already (no file is created today either).
- [ ] **Step 7: Wire persistence into `runSketch`** — three exact edits in `src/cli.ts`:

1. Imports — add the path import after the `node:fs` import, and the backend import between `./chip.js` and `./trace.js`:

```ts
import { readFileSync } from "node:fs";
import { dirname, basename, join } from "node:path";
import { compileSketch } from "./compile.js";
import { createChip } from "./chip.js";
import { FileEEPROMBackend } from "./eepromFile.js";
import { formatPinChange } from "./trace.js";
import { version } from "./version.js";
```

2. Replace the chip-creation lines at the top of `runSketch`:

```ts
  const compiled = compileSketch(args.sketch!);
  const chip = createChip();
```

with:

```ts
  const compiled = compileSketch(args.sketch!);
  // EEPROM persistence: <sketch>.eeprom beside the sketch — loaded if it
  // exists, saved at graceful exit (see the save rule below). --fresh-eeprom
  // starts blank and saves nothing: pure scratch, zero side effects.
  const eepromPath = join(dirname(args.sketch!), `${basename(args.sketch!, ".ino")}.eeprom`);
  const eepromBackend = args.freshEeprom ? undefined : new FileEEPROMBackend(eepromPath);
  const chip = createChip(eepromBackend === undefined ? undefined : { eepromBackend });
```

3. The save slot — after the dangling-prompt newline block, before `flushAndExit(0)`:

```ts
  // A dangling "> " prompt gets a newline so the shell prompt returns clean.
  if (ttyPrompt && promptPending) {
    writeStdout("\n");
  }
  // Save EEPROM state before exiting — both the --duration end and the Ctrl-C
  // path converge here. Skip when the file never existed and the chip's
  // EEPROM is still blank: an EEPROM-free sketch leaves nothing behind.
  if (eepromBackend !== undefined && (eepromBackend.fileExisted || !eepromBackend.isBlank())) {
    eepromBackend.save();
  }
  flushAndExit(0);
```

- [ ] **Step 8: Update the help text (`printHelp` in `src/cli.ts`)** — after the `--realtime` line, add exactly (flag descriptions align at the same column as the neighbors):

```
  --fresh-eeprom     start from a blank EEPROM and save nothing at exit
```

- [ ] **Step 9: Update `README.md`** — two edits:

1. Usage block — after the `--realtime` line:

```
  --fresh-eeprom      start from a blank EEPROM and save nothing at exit
```

2. After the `--realtime` bullet paragraph (the one ending "roughly 6× realtime on a typical Mac."), before the "Typing into a running sketch" paragraph, add:

```markdown
- **EEPROM persists between runs.** Each sketch's EEPROM is saved to
  `<sketch>.eeprom` beside it at graceful exit and reloaded on the next run —
  writes survive restarts, like the real thing. A sketch that never touches
  EEPROM leaves no file behind. `--fresh-eeprom` starts from a blank EEPROM
  and saves nothing — a clean slate for debugging.
```

- [ ] **Step 10: Add `*.eeprom` to `.gitignore`** — state files are user-local artifacts; a run of any EEPROM-using sketch must not dirty the tree. The file becomes:

```
node_modules/
dist/
build/
*.tgz
*.eeprom
```

- [ ] **Step 11: Run the full suite**

Run: `npm test`
Expected: build clean; ALL tests pass — the 6 new tests (2 parseArgs + 4 e2e) plus the pre-existing suite, including Task 1's compile test, Task 2's backend/chip tests, and the SIGINT and millis pins.

- [ ] **Step 12: Commit**

```bash
git add src/cli.ts test/cli.test.ts test/cli-e2e.test.ts README.md .gitignore
git commit -m "cli: persist EEPROM across runs, with --fresh-eeprom for a clean slate"
```
---

### Task 4: Version bump 0.3.0

**Files:**
- Modify: `src/version.ts`, `package.json`, `package-lock.json` (via `npm version`)

- [ ] **Step 1: Bump `src/version.ts`** — the single line:

```ts
export const version = "0.2.0";
```

becomes:

```ts
export const version = "0.3.0";
```

- [ ] **Step 2: Sync the package manifests** — run `npm version 0.3.0 --no-git-tag-version` (updates `package.json` and `package-lock.json` — exactly how the 0.2.0 bump landed; no git tag, no commit from npm itself).

- [ ] **Step 3: Verify**

Run: `npm run build && node dist/cli.js --version`
Expected: prints `0.3.0`.

- [ ] **Step 4: Commit**

```bash
git add src/version.ts package.json package-lock.json
git commit -m "bump version to 0.3.0"
```
