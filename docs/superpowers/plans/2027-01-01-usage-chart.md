# Startup Utilization Chart Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Print a 40-cell flash/SRAM utilization chart under the existing startup banner and sections table on every `ardusim run`.

**Architecture:** One pure formatter (`formatChart`) in `src/usage.ts` turns the loaded sections into two bar lines — the flash bar from sections with a flash LMA, the sram bar from sections with an sram VMA — mirroring avr-size's arithmetic so the bars and the banner can never disagree. `src/cli.ts` appends it to the existing best-effort stderr write; nothing else changes.

**Tech Stack:** TypeScript (NodeNext, strict), Node's `node --test`, real AVR toolchain probes (avr-size / avr-objdump), no mocks.

**Spec:** `docs/superpowers/specs/2027-01-01-usage-chart-design.md`

## Global Constraints

- Diagnostics are stderr only, written before any run output (repo convention: sketch Serial → stdout).
- Banner and sections table text stay byte-identical — the change is additive.
- Bar width fixed at 40 cells; fill `█` (U+2588), free `░` (U+2591); no colors, no terminal-width adaptation.
- Segment cells: `Math.round((size / spaceBytes) * 40)` per section, no minimum (a 72-byte section rounds to 0 cells).
- Free bytes: `max(spaceBytes - sum(segment sizes), 0)`; used cells clamped to 40.
- Free count right-aligned to 5 columns (`String(free).padStart(5)`) so the two `free` words line up.
- Labels `flash`/`sram` padded to 5 (`padEnd(5)`) before ` |`.
- Flash bar = sections with `lma < 0x00800000`, sorted by LMA; sram bar = sections with `vma >= 0x00800000`, sorted by VMA. `.data` appears in both (image in flash, instance in sram), matching the banner's flash = text + data, ram = data + bss.
- Tests use the real toolchain, no mocks; exact wording pinned in pure-formatter tests with hardcoded inputs (toolchain-size drift must not break them).
- Commit messages: short lowercase imperative.
- `npm run build` (tsc compiles `src/` only, emits `dist/`, which is gitignored); tests run raw TS against `dist/` via `node --test test/`.

## Review Focus

- Oversized sketch (a section at or past a space): the bar must clamp to full and free must read 0 — never negative, never overflowed. Pinned by the clamp test in Task 1.
- Sketch with no sram sections (code-only asm sketch): the sram bar is all free, 2048 free. Pinned by the same Task 1 test.
- Chart disagreeing with the banner (chart computed from different numbers): the e2e reconciliation — banner used bytes + chart free bytes = chip total, both spaces — in Task 2.

---

### Task 1: `formatChart` — the pure chart formatter

**Files:**
- Modify: `src/usage.ts` (add after `formatSections`)
- Test: `test/usage.test.ts`

**Interfaces:**
- Consumes: `Section` (`{ name: string; size: number; vma: number; lma: number }`, same file), `DATA_SPACE_BASE` (`0x00800000`, private const in the file), `FLASH_BYTES`/`SRAM_BYTES` (imported from `./chip.js`).
- Produces: `formatChart(sections: Section[]): string` — two lines joined with `\n`, no header line. Task 2 wires it into the CLI.

- [ ] **Step 1: Write the failing tests**

Extend the `../dist/usage.js` import in `test/usage.test.ts` with `formatChart`, then append:

```ts
// The utilization chart under the table: one 40-cell bar per memory space,
// sections as proportional blocks, free space trailing, free bytes counted.
// Pinned on blink's real geometry (same input as the sections test):
// flash .text 21156 -> 25.8 -> 26 cells, .data image 72 -> 0.1 -> 0;
// sram .data 72 -> 1.4 -> 1, .bss 194 -> 3.8 -> 4.
test("formats the utilization chart", () => {
  const sections = [
    { name: ".data", size: 0x48, vma: 0x00800100, lma: 0x000052a4 },
    { name: ".text", size: 0x52a4, vma: 0x00000000, lma: 0x00000000 },
    { name: ".bss", size: 0xc2, vma: 0x00800148, lma: 0x00800148 },
  ];
  assert.equal(
    formatChart(sections),
    [
      "flash |" + "█".repeat(26) + "░".repeat(14) + "| 11540 free",
      "sram  |" + "█".repeat(5) + "░".repeat(35) + "|  1782 free",
    ].join("\n")
  );
});

// A section at the full chip size must not overflow the bar or push free
// negative; a sketch with no sram sections draws an all-free sram bar.
test("clamps an oversized flash and draws an empty sram", () => {
  const sections = [{ name: ".text", size: FLASH_BYTES, vma: 0, lma: 0 }];
  assert.equal(
    formatChart(sections),
    [
      "flash |" + "█".repeat(40) + "|     0 free",
      "sram  |" + "░".repeat(40) + "|  2048 free",
    ].join("\n")
  );
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm run build >/dev/null && node --test test/usage.test.ts`
Expected: FAIL — `SyntaxError: The requested module '../dist/usage.js' does not provide an export named 'formatChart'`.

- [ ] **Step 3: Implement `formatChart(sections: Section[]): string` in `src/usage.ts`**

After `formatSections`. The tests pin the output; these are the decided values — width 40, per-section `Math.round` with no minimum, clamps, `padStart(5)` free count:

```ts
const CHART_WIDTH = 40;

export function formatChart(sections: Section[]): string {
  // Flash bar: sections whose image is stored in flash (LMA below the data
  // space base). Sram bar: sections that live in sram (VMA at or above it).
  // A section can be in both (.data: image in flash, instance in sram) —
  // the same arithmetic avr-size uses, so the bars and the banner agree.
  const flashSegs = sections.filter((s) => s.lma < DATA_SPACE_BASE).sort((a, b) => a.lma - b.lma);
  const sramSegs = sections.filter((s) => s.vma >= DATA_SPACE_BASE).sort((a, b) => a.vma - b.vma);
  const bar = (label: string, segs: Section[], total: number): string => {
    const cells = Math.min(
      segs.reduce((n, s) => n + Math.round((s.size / total) * CHART_WIDTH), 0),
      CHART_WIDTH
    );
    const free = Math.max(total - segs.reduce((n, s) => n + s.size, 0), 0);
    return `${label.padEnd(5)} |${"█".repeat(cells)}${"░".repeat(CHART_WIDTH - cells)}| ${String(free).padStart(5)} free`;
  };
  return `${bar("flash", flashSegs, FLASH_BYTES)}\n${bar("sram", sramSegs, SRAM_BYTES)}`;
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm run build && node --test test/usage.test.ts`
Expected: PASS — all usage tests, including the two new ones.

- [ ] **Step 5: Commit**

```bash
git add src/usage.ts test/usage.test.ts
git commit -m "usage: format the flash/sram utilization chart"
```

### Task 2: wire the chart into `runSketch`

**Files:**
- Modify: `src/cli.ts` (the `./usage.js` import; the best-effort stderr block in `runSketch`)
- Test: `test/cli-e2e.test.ts`

**Interfaces:**
- Consumes: `formatChart(sections: Section[]): string` (Task 1), alongside the existing `measureSections`, `formatSections`, `formatUsage`, `measureUsage`.
- Produces: nothing downstream — the chart is the last line of the startup block.

- [ ] **Step 1: Write the failing e2e test**

Append to `test/cli-e2e.test.ts`:

```ts
// The chart sits under the banner and table, and its numbers must reconcile
// with the banner's: used bytes + free bytes = the chip total, for both
// spaces. The bar itself is 40 cells.
test("e2e: run prints the utilization chart under the sections table", async () => {
  compileSketch("examples/blink.ino"); // warm the hex cache
  const res = await runCli(["run", "examples/blink.ino", "--duration", "1"]);
  assert.equal(res.code, 0);
  const flashBar = res.stderr.match(/^flash \|(.{40})\| (\d+) free$/m);
  assert.ok(flashBar, `flash chart line missing, got: ${JSON.stringify(res.stderr)}`);
  const flashBanner = res.stderr.match(/flash: (\d+)\/32768 bytes/);
  assert.ok(flashBanner, "flash banner line missing");
  assert.equal(Number(flashBanner[1]) + Number(flashBar[2]), 32768);
  const sramBar = res.stderr.match(/^sram  \|(.{40})\| (\d+) free$/m);
  assert.ok(sramBar, "sram chart line missing");
  const ramBanner = res.stderr.match(/ram: (\d+)\/2048 bytes/);
  assert.ok(ramBanner, "ram banner line missing");
  assert.equal(Number(ramBanner[1]) + Number(sramBar[2]), 2048);
  // Chart comes after the sections table.
  assert.ok(res.stderr.indexOf("sections loaded") < res.stderr.indexOf("flash |"));
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm run build >/dev/null && node --test test/cli-e2e.test.ts`
Expected: FAIL — `flash chart line missing` (dist has `formatChart` from Task 1, but the CLI doesn't print it yet).

- [ ] **Step 3: Wire it in `src/cli.ts`**

Add `formatChart` to the `./usage.js` import. In `runSketch`'s best-effort block, measure sections once and emit all three blocks in one write:

```ts
  try {
    const sections = measureSections(compiled.elfPath);
    const banner = formatUsage(measureUsage(compiled.elfPath));
    const breakdown = formatSections(sections);
    const chart = formatChart(sections);
    writeStderr(`${banner}\n${breakdown}\n${chart}\n`);
  } catch (e) {
    writeStderr(`could not measure memory usage: ${messageOf(e)}\n`);
  }
```

- [ ] **Step 4: Run the test to verify it passes, then the full suite**

Run: `node --test test/cli-e2e.test.ts && npm test`
Expected: the new e2e passes; full suite green (54 tests).

- [ ] **Step 5: Eyeball the real output**

Run: `node dist/cli.js run examples/blink.ino --duration 1 2>&1 >/dev/null`
Expected: banner, table, then the two chart lines — `.text` visibly a 26-of-40 block, not the whole bar. Repeat with `examples/eeprom-remember.ino`.

- [ ] **Step 6: Commit**

```bash
git add src/cli.ts test/cli-e2e.test.ts
git commit -m "cli: draw the utilization chart at startup"
```