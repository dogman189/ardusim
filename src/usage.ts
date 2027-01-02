/**
 * Memory-footprint probe for the `ardusim run` startup banner (AVR targets).
 *
 * Two reads of the build's ELF:
 * - measureUsage (avr-size): the flash/RAM totals, using the Arduino IDE's
 *   arithmetic — program storage (flash) is text + data, dynamic memory
 *   (RAM) is data + bss.
 * - measureSections (avr-objdump -h): the per-section breakdown — which ELF
 *   sections are actually loaded into the chip (the ALLOC flag), where each
 *   lives (flash vs sram, from the VMA), and which are copied from flash at
 *   boot (.data: an sram VMA with a flash LMA).
 *
 * AVR-only: uno-r4 (Renesas RA4M1, QEMU backend) does not emit avr-size/
 * avr-objdump compatible startup banners.
 */

import { spawnSync } from "node:child_process";
import { FLASH_BYTES, SRAM_BYTES } from "./chip.js";

export interface Usage {
  flashUsed: number;
  ramUsed: number;
}

export interface Sizing {
  flashBytes: number;
  sramBytes: number;
}

const UNO_SIZING: Sizing = { flashBytes: FLASH_BYTES, sramBytes: SRAM_BYTES };

export interface Section {
  name: string;
  size: number;
  vma: number;
  lma: number;
}

// AVR ELF convention: an address at or above this base is data space
// (SRAM); below it is program space (flash). The low 16 bits are the
// address worth displaying.
const DATA_SPACE_BASE = 0x00800000;

// Display an address as 0xNNNN: the low 16 bits, zero-padded to 4 digits.
function hex4(n: number): string {
  return "0x" + (n & 0xffff).toString(16).padStart(4, "0");
}

/**
 * Probe the ELF avr-gcc produced for `elfPath`. Throws with a user-facing
 * message when the probe cannot run or its output cannot be read.
 */
export function measureUsage(elfPath: string): Usage {
  const r = spawnSync("avr-size", [elfPath], { encoding: "utf8" });
  if (r.error) {
    throw new Error(`failed to start avr-size: ${r.error.message}`);
  }
  if (r.status !== 0) {
    throw new Error(`avr-size failed:\n${r.stdout ?? ""}${r.stderr ?? ""}`);
  }
  // Berkeley format: a header line, then one line of
  // text/data/bss/dec/hex/filename. The first line starting with a digit
  // is the row we want.
  const row = `${r.stdout ?? ""}`
    .split("\n")
    .find((l) => /^\s*\d/.test(l));
  if (row === undefined) {
    throw new Error(
      `avr-size produced no readable output:\n${r.stdout ?? ""}${r.stderr ?? ""}`
    );
  }
  const parts = row.trim().split(/\s+/);
  const text = Number(parts[0]);
  const data = Number(parts[1]);
  const bss = Number(parts[2]);
  if (!Number.isFinite(text) || !Number.isFinite(data) || !Number.isFinite(bss)) {
    throw new Error(`could not parse avr-size output: ${row}`);
  }
  return {
    flashUsed: text + data, // program storage: code + initialized data
    ramUsed: data + bss,    // dynamic memory: initialized data + zero-fill
  };
}

/**
 * The one-line banner. Pure, so tests can pin the exact wording. Defaults to
 * the Uno (328P) sizing; other chips pass their own flash/sram totals.
 */
export function formatUsage(usage: Usage, sizing: Sizing = UNO_SIZING): string {
  const flashPct = Math.round((usage.flashUsed / sizing.flashBytes) * 100);
  const ramPct = Math.round((usage.ramUsed / sizing.sramBytes) * 100);
  return `flash: ${usage.flashUsed}/${sizing.flashBytes} bytes (${flashPct}%), ram: ${usage.ramUsed}/${sizing.sramBytes} bytes (${ramPct}%)`;
}

// Which memory space an address lives in: at or above the data-space base
// is SRAM, below it is flash (program space).
function spaceOf(vma: number): "flash" | "sram" {
  return vma >= DATA_SPACE_BASE ? "sram" : "flash";
}

/**
 * The ELF's loaded sections: name, size, and the addresses they occupy.
 * avr-objdump -h lists every section, two lines each — an address row, then
 * a flags row. Only ALLOC sections load into the chip; .comment, .note, and
 * the .debug_* rows never touch the memory map. Section names can overrun
 * the column widths, so fields are matched by pattern, not position. Throws
 * with a user-facing message when the probe cannot run or its output cannot
 * be read.
 */
export function measureSections(elfPath: string): Section[] {
  const r = spawnSync("avr-objdump", ["-h", elfPath], { encoding: "utf8" });
  if (r.error) {
    throw new Error(`failed to start avr-objdump: ${r.error.message}`);
  }
  if (r.status !== 0) {
    throw new Error(`avr-objdump failed:\n${r.stdout ?? ""}${r.stderr ?? ""}`);
  }
  const lines = `${r.stdout ?? ""}`.split("\n");
  const row = /^\s*(\d+)\s+(\.\S+)\s+([0-9a-f]+)\s+([0-9a-f]+)\s+([0-9a-f]+)/;
  const sections: Section[] = [];
  for (let i = 0; i < lines.length; i++) {
    const m = row.exec(lines[i]);
    if (m === null) continue;
    if (!(lines[i + 1] ?? "").trim().includes("ALLOC")) continue;
    sections.push({
      name: m[2],
      size: Number.parseInt(m[3], 16),
      vma: Number.parseInt(m[4], 16),
      lma: Number.parseInt(m[5], 16),
    });
  }
  return sections;
}

/**
 * The sections block, pure so tests pin the exact wording: one line per
 * loaded section, sorted by address (flash first, then sram — the banner's
 * flash-then-ram order). Columns align to the widest values in this run. A
 * section that lives in sram but is stored in flash (.data) carries its load
 * address, copied at boot.
 */
export function formatSections(sections: Section[]): string {
  const sorted = [...sections].sort((a, b) => a.vma - b.vma);
  const nameW = sorted.reduce((w, s) => Math.max(w, s.name.length), 0);
  const sizeW = sorted.reduce((w, s) => Math.max(w, String(s.size).length), 0);
  const whereW = sorted.reduce((w, s) => Math.max(w, spaceOf(s.vma).length), 0) + 1;
  const lines = ["sections loaded into the chip:"];
  for (const s of sorted) {
    const note =
      spaceOf(s.vma) === "sram" && s.lma < DATA_SPACE_BASE
        ? `  (stored in flash @ ${hex4(s.lma)})`
        : "";
    lines.push(
      `  ${s.name.padEnd(nameW)}  ${String(s.size).padStart(sizeW)} bytes  ${spaceOf(s.vma).padEnd(whereW)}@ ${hex4(s.vma)}${note}`
    );
  }
  return lines.join("\n");
}

const CHART_WIDTH = 40;

/**
 * The utilization chart, pure so tests pin the exact wording: one bar per
 * memory space, each loaded section a block sized by its real byte count,
 * free space trailing, and a free-byte count. The flash bar holds the
 * sections whose image is stored in flash (LMA below the data-space base);
 * the sram bar the sections that live in sram (VMA at or above it). A
 * section can be in both (.data: image in flash, instance in sram) — the
 * same arithmetic avr-size uses, so the bars and the banner agree.
 */
export function formatChart(sections: Section[], sizing: Sizing = UNO_SIZING): string {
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
  return `${bar("flash", flashSegs, sizing.flashBytes)}\n${bar("sram", sramSegs, sizing.sramBytes)}`;
}