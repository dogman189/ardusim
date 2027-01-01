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

test("eepromFile: sized backend round-trips address 4000 and saves 4096 bytes", () => {
  const dir = mkdtempSync(join(tmpdir(), "ardusim-eeprom-"));
  const path = join(dir, "mega.eeprom");
  try {
    const backend = new FileEEPROMBackend(path, 4096);
    assert.ok(backend.isBlank());
    backend.writeMemory(4000, 0x7e);
    assert.equal(backend.readMemory(4000), 0x7e);
    backend.save();
    assert.equal(
      readFileSync(path).length,
      4096,
      "save writes exactly the configured size"
    );

    const reloaded = new FileEEPROMBackend(path, 4096);
    assert.equal(reloaded.fileExisted, true);
    assert.equal(reloaded.readMemory(4000), 0x7e);
    assert.equal(reloaded.readMemory(0), 0xff);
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