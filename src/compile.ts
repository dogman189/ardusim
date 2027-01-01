/**
 * Compile pipeline: .ino sketch -> avr-gcc -> Intel HEX, cached by content
 * hash. Compiler errors surface verbatim (design requirement, not a stack
 * trace).
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  readdirSync,
} from "node:fs";
import { dirname, join, resolve, basename } from "node:path";
import { fileURLToPath } from "node:url";
import { preprocessIno } from "./ino.js";

export interface CompileResult {
  hexPath: string;
  elfPath: string;
  buildDir: string;
}

// Repo root: dist/compile.js -> .. ; src/compile.ts (node type-stripping) -> ..
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const CORE_DIR = join(ROOT, "vendor", "arduino-core", "cores", "arduino");
const VARIANT_DIR = join(ROOT, "vendor", "arduino-core", "variants", "standard");
const EEPROM_LIB_DIR = join(ROOT, "vendor", "arduino-core", "libraries", "EEPROM", "src");
const MCU = "atmega328p";
const F_CPU = "16000000L";
const CORE_EXTENSIONS = [".c", ".cpp", ".S"];

// Compile + link flags — single source of truth: hashed into the build cache
// key AND passed to avr-gcc, so a flag change always invalidates cached
// builds. -ffunction-sections/-fdata-sections give every function and data
// object its own section; --gc-sections lets the linker drop the Arduino
// core code a sketch never calls — blink links ~2.4 KB of real code instead
// of ~21 KB including unreachable tone/String/dtoa/malloc.
const FLAGS = [
  `-mmcu=${MCU}`,
  "-Wall",
  "-Os",
  `-DF_CPU=${F_CPU}`,
  "-ffunction-sections",
  "-fdata-sections",
  "-Wl,--gc-sections",
];

interface RunResult {
  ok: boolean;
  output: string;
}

function run(cmd: string, args: string[]): RunResult {
  const r = spawnSync(cmd, args, {
    encoding: "utf8",
    cwd: ROOT,
    maxBuffer: 16 * 1024 * 1024,
  });
  if (r.error) {
    return {
      ok: false,
      output: `failed to start ${cmd}: ${r.error.message}`,
    };
  }
  const output = `${r.stdout ?? ""}${r.stderr ?? ""}`;
  return { ok: r.status === 0, output };
}

function requireTool(cmd: string): void {
  const r = run(cmd, ["--version"]);
  if (!r.ok) {
    throw new Error(
      `${cmd} is not available on PATH.\n` +
        `One-time setup (macOS): brew tap osx-cross/avr && brew trust osx-cross/avr && brew install avr-gcc\n` +
        (r.output ? `Details:\n${r.output}` : "")
    );
  }
}

/** Recursively collect files under `dir` whose extension is in `extensions`. */
function collectSources(dir: string, extensions: string[]): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      found.push(...collectSources(full, extensions));
    } else if (extensions.some((ext) => entry.name.endsWith(ext))) {
      found.push(full);
    }
  }
  return found.sort();
}

/**
 * Compile a .ino sketch to Intel HEX (+ ELF) for the ATmega328P.
 *
 * Results are cached under build/<sha256-of-inputs>/ : the hash covers the
 * sketch source, sibling sources in the sketch directory, the vendored core
 * version, the compiler version, and the build flags, so any edit invalidates
 * the cache.
 *
 * Throws an Error containing the verbatim compiler output on failure.
 */
export function compileSketch(sketchPath: string): CompileResult {
  const abs = resolve(sketchPath);
  if (!abs.endsWith(".ino")) {
    throw new Error(`ardusim compiles .ino sketches; got: ${sketchPath}`);
  }
  requireTool("avr-gcc");
  requireTool("avr-objcopy");

  const dir = dirname(abs);
  const base = basename(abs, ".ino");

  const sketchSource = readFileSync(abs, "utf8");
  const siblings = readdirSync(dir)
    .filter((f) => /\.(c|cpp|h|hpp)$/.test(f))
    .sort();

  const coreVersion = readFileSync(
    join(ROOT, "vendor", "arduino-core", "VERSION"),
    "utf8"
  );
  const gccVersion = run("avr-gcc", ["--version"]);

  const payload = JSON.stringify({
    sketch: sketchSource,
    siblings: siblings.map((f) => readFileSync(join(dir, f), "utf8")),
    coreVersion,
    gccVersion: gccVersion.output,
    flags: FLAGS,
  });
  const hash = createHash("sha256").update(payload).digest("hex").slice(0, 16);

  const buildDir = join(ROOT, "build", hash);
  const hexPath = join(buildDir, "sketch.hex");
  const elfPath = join(buildDir, "sketch.elf");

  if (existsSync(hexPath)) {
    return { hexPath, elfPath, buildDir };
  }

  mkdirSync(buildDir, { recursive: true });
  const cppPath = join(buildDir, `${base}.cpp`);
  writeFileSync(cppPath, preprocessIno(sketchSource));

  const sources = [
    cppPath,
    ...siblings
      .filter((f) => /\.(c|cpp)$/.test(f))
      .map((f) => join(dir, f)),
    ...collectSources(CORE_DIR, CORE_EXTENSIONS),
  ];

  const args = [
    ...FLAGS,
    `-I${CORE_DIR}`,
    `-I${VARIANT_DIR}`,
    `-I${EEPROM_LIB_DIR}`,
    `-I${dir}`,
    ...sources,
    "-o",
    elfPath,
  ];

  const r = run("avr-gcc", args);
  if (!r.ok) {
    throw new Error(
      `avr-gcc failed to compile ${sketchPath}:\n${r.output}`
    );
  }
  const o = run("avr-objcopy", ["-O", "ihex", elfPath, hexPath]);
  if (!o.ok) {
    throw new Error(`avr-objcopy failed:\n${o.output}`);
  }
  return { hexPath, elfPath, buildDir };
}
