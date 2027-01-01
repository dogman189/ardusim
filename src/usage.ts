/**
 * Memory-footprint probe for the `ardusim run` startup banner.
 *
 * Numbers come from avr-size on the build's ELF, using the same arithmetic
 * as the Arduino IDE: program storage (flash) is text + data, dynamic
 * memory (RAM) is data + bss.
 */

import { spawnSync } from "node:child_process";
import { FLASH_BYTES, SRAM_BYTES } from "./chip.js";

export interface Usage {
  flashUsed: number;
  ramUsed: number;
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

/** The one-line banner. Pure, so tests can pin the exact wording. */
export function formatUsage(usage: Usage): string {
  const flashPct = Math.round((usage.flashUsed / FLASH_BYTES) * 100);
  const ramPct = Math.round((usage.ramUsed / SRAM_BYTES) * 100);
  return `flash: ${usage.flashUsed}/${FLASH_BYTES} bytes (${flashPct}%), ram: ${usage.ramUsed}/${SRAM_BYTES} bytes (${ramPct}%)`;
}