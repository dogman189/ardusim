/**
 * File-backed EEPROM: the chip's EEPROM as a file beside the sketch.
 *
 * The size defaults to EEPROM_BYTES (the Uno's 1 KB) and can be sized for
 * larger chips (the Mega's 4 KB). Composes avr8js's EEPROMMemoryBackend
 * rather than reimplementing it, so write/erase semantics (AND-on-write,
 * 0xff fill, 0xff erase) and the blank slate stay byte-identical to an
 * in-memory chip. The file is raw bytes — one per EEPROM address, no header:
 *   - missing file  -> blank (all 0xff, today's behavior)
 *   - short file    -> remainder pads with 0xff
 *   - long file     -> first sizeBytes bytes are used
 *
 * The chip module stays free of filesystem code by design: the CLI
 * constructs this and passes it through createChip({ eepromBackend }).
 */

import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { EEPROMMemoryBackend, type EEPROMBackend } from "avr8js";
import { EEPROM_BYTES } from "./chip.js";

export class FileEEPROMBackend implements EEPROMBackend {
  private readonly inner: EEPROMMemoryBackend;
  private readonly path: string;

  /** Whether the state file existed when this backend was constructed. */
  readonly fileExisted: boolean;

  constructor(path: string, sizeBytes: number = EEPROM_BYTES) {
    this.path = path;
    // Blank slate: EEPROMMemoryBackend fills memory with 0xff.
    this.inner = new EEPROMMemoryBackend(sizeBytes);
    this.fileExisted = existsSync(path);
    if (this.fileExisted) {
      const raw = readFileSync(path);
      // Short files pad (the remainder stays 0xff); long files truncate to
      // the first sizeBytes bytes.
      this.inner.memory.set(raw.subarray(0, Math.min(raw.length, sizeBytes)));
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

  /** Write the current EEPROM contents to the state file atomically. */
  save(): void {
    const tmp = `${this.path}.tmp`;
    writeFileSync(tmp, this.inner.memory);
    renameSync(tmp, this.path);
  }
}