// The startup footprint banner `ardusim run` prints on stderr: the exact
// wording is pinned here, and the probe runs against real avr-size output
// (the repo's tests use the real toolchain everywhere else — no mocks).
import { test } from "node:test";
import assert from "node:assert/strict";
import { compileSketch } from "../dist/compile.js";
import { measureUsage, formatUsage, measureSections, formatSections, formatChart } from "../dist/usage.js";
import { FLASH_BYTES, SRAM_BYTES } from "../dist/chip.js";

test("formats the startup usage line", () => {
  assert.equal(
    formatUsage({ flashUsed: 21228, ramUsed: 266 }),
    "flash: 21228/32768 bytes (65%), ram: 266/2048 bytes (13%)"
  );
  assert.equal(
    formatUsage({ flashUsed: 0, ramUsed: 0 }),
    "flash: 0/32768 bytes (0%), ram: 0/2048 bytes (0%)"
  );
});

test("measures real compiled sketches", () => {
  const blink = compileSketch("examples/blink.ino");
  const usage = measureUsage(blink.elfPath);
  assert.ok(usage.flashUsed > 0, "flash used should be positive");
  assert.ok(usage.flashUsed < FLASH_BYTES, "flash used should fit the chip");
  assert.ok(usage.ramUsed >= 0, "ram used cannot be negative");
  assert.ok(usage.ramUsed < SRAM_BYTES, "ram used should fit the chip");

  // The bigger sketch must report more flash than the smaller one —
  // the probe distinguishes sketches, not just "some number".
  const remember = compileSketch("examples/eeprom-remember.ino");
  assert.ok(
    measureUsage(remember.elfPath).flashUsed > usage.flashUsed,
    "eeprom-remember (bigger sketch) should use more flash than blink"
  );
});

// The CLI's best-effort banner depends on this contract: a path avr-size
// cannot read must throw (surfacing as the one-line warning), never
// silently report zeros.
test("measureUsage throws on a file avr-size cannot read", () => {
  assert.throws(() => measureUsage("examples/blink.ino"), (err: unknown) => {
    assert.ok(err instanceof Error);
    return err.message.length > 0;
  });
});

// The sections breakdown printed under the banner: which ELF sections
// occupy the chip, and where. formatSections is pure — the exact wording
// is pinned here, using blink's real section geometry (text 0x52a4, data
// 0x48 @ sram 0x0100 stored in flash 0x52a4, bss 0xc2 @ sram 0x0148).
// The formatter sorts by address, so the input order below (avr-objdump's
// .data/.text/.bss) does not matter.
test("formats the sections breakdown", () => {
  const sections = [
    { name: ".data", size: 0x48, vma: 0x00800100, lma: 0x000052a4 },
    { name: ".text", size: 0x52a4, vma: 0x00000000, lma: 0x00000000 },
    { name: ".bss", size: 0xc2, vma: 0x00800148, lma: 0x00800148 },
  ];
  assert.equal(
    formatSections(sections),
    [
      "sections loaded into the chip:",
      "  .text  21156 bytes  flash @ 0x0000",
      "  .data     72 bytes  sram  @ 0x0100  (stored in flash @ 0x52a4)",
      "  .bss     194 bytes  sram  @ 0x0148",
    ].join("\n")
  );
});

// measureSections parses real avr-objdump -h output: the three loaded
// sections are present with positive sizes, the ALLOC filter drops the
// debug/metadata sections that never load, and the VMA separates flash
// (.text) from sram (.data/.bss).
test("measures the real loaded sections of a compiled sketch", () => {
  const blink = compileSketch("examples/blink.ino");
  const sections = measureSections(blink.elfPath);
  const byName = new Map(sections.map((s) => [s.name, s]));

  assert.ok(byName.has(".text"), ".text should be listed");
  assert.ok(byName.has(".data"), ".data should be listed");
  assert.ok(byName.has(".bss"), ".bss should be listed");
  assert.ok(byName.get(".text")!.size > 0, ".text size should be positive");
  assert.ok(byName.get(".data")!.size > 0, ".data size should be positive");
  assert.ok(byName.get(".bss")!.size > 0, ".bss size should be positive");

  // The ALLOC filter: sections that never load must not be listed.
  assert.ok(!byName.has(".debug_info"), ".debug_info should be filtered out");
  assert.ok(!byName.has(".comment"), ".comment should be filtered out");

  // flash vs sram, from the VMA: .text is flash, .data/.bss are sram.
  assert.ok(byName.get(".text")!.vma < 0x00800000, ".text vma should be flash");
  assert.ok(byName.get(".data")!.vma >= 0x00800000, ".data vma should be sram");
  assert.ok(byName.get(".bss")!.vma >= 0x00800000, ".bss vma should be sram");
});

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

// Mega sizing (256 KB flash / 8 KB SRAM) keeps the same wording shape,
// only the totals and percentages change; the chart cells scale to it.
test("formats usage and chart with Mega chip sizing", () => {
  const mega = { flashBytes: 262144, sramBytes: 8192 };
  assert.equal(
    formatUsage({ flashUsed: 21228, ramUsed: 266 }, mega),
    "flash: 21228/262144 bytes (8%), ram: 266/8192 bytes (3%)"
  );
  const sections = [
    { name: ".data", size: 0x48, vma: 0x00800100, lma: 0x000052a4 },
    { name: ".text", size: 0x52a4, vma: 0x00000000, lma: 0x00000000 },
    { name: ".bss", size: 0xc2, vma: 0x00800148, lma: 0x00800148 },
  ];
  assert.equal(
    formatChart(sections, mega),
    [
      "flash |" + "█".repeat(3) + "░".repeat(37) + "| 240916 free",
      "sram  |" + "█".repeat(1) + "░".repeat(39) + "|  7926 free",
    ].join("\n")
  );
});