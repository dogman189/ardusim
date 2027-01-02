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
import { measureUsage } from "./usage.js";

export interface CompileResult {
  hexPath: string;
  elfPath: string;
  buildDir: string;
}

export type ChipName = "uno" | "mega2560" | "uno-r4";
export type ChipArch = "avr" | "arm";

export interface ChipTarget {
  arch: ChipArch;
  mcu: string;
  variantDir?: string;
  fcpu: string;
  defaultClockMhz: number;
  sramBytes: number;
  // Toolchain names (for diagnostics / future compile backends).
  gcc?: string;
  objcopy?: string;
  size?: string;
}

// Repo root: dist/compile.js -> .. ; src/compile.ts (node type-stripping) -> ..
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const CORE_DIR = join(ROOT, "vendor", "arduino-core", "cores", "arduino");
const VARIANTS_DIR = join(ROOT, "vendor", "arduino-core", "variants");
const EEPROM_LIB_DIR = join(ROOT, "vendor", "arduino-core", "libraries", "EEPROM", "src");
const DEFAULT_CLOCK_MHZ = 16;
const CORE_EXTENSIONS = [".c", ".cpp", ".S"];

export const CHIP_TARGETS: Record<ChipName, ChipTarget> = {
  uno: {
    arch: "avr",
    mcu: "atmega328p",
    variantDir: join(VARIANTS_DIR, "standard"),
    fcpu: "16000000L",
    defaultClockMhz: 16,
    sramBytes: 2048,
    gcc: "avr-gcc",
    objcopy: "avr-objcopy",
    size: "avr-size",
  },
  mega2560: {
    arch: "avr",
    mcu: "atmega2560",
    variantDir: join(VARIANTS_DIR, "mega"),
    fcpu: "16000000L",
    defaultClockMhz: 16,
    sramBytes: 8192,
    gcc: "avr-gcc",
    objcopy: "avr-objcopy",
    size: "avr-size",
  },
  "uno-r4": {
    arch: "arm",
    mcu: "cortex-m4",
    fcpu: "48000000L",
    defaultClockMhz: 48,
    sramBytes: 262144,
    gcc: "arm-none-eabi-gcc",
    objcopy: "arm-none-eabi-objcopy",
    size: "arm-none-eabi-size",
  },
};

const CHIP_SRAM_BYTES: Record<ChipName, number> = {
  uno: 2048,
  mega2560: 8192,
  "uno-r4": 262144,
};

// Compile + link flags — single source of truth: hashed into the build cache
// key AND passed to avr-gcc, so a flag change always invalidates cached
// builds. -ffunction-sections/-fdata-sections give every function and data
// object its own section; --gc-sections lets the linker drop the Arduino
// core code a sketch never calls — blink links ~2.4 KB of real code instead
// of ~21 KB including unreachable tone/String/dtoa/malloc.
function flagsFor(target: ChipTarget, fCpu: string): string[] {
  return [
    `-mmcu=${target.mcu}`,
    "-Wall",
    "-Os",
    `-DF_CPU=${fCpu}`,
    "-ffunction-sections",
    "-fdata-sections",
    "-Wl,--gc-sections",
  ];
}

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
 * Compile a .ino sketch to Intel HEX (+ ELF) for the selected chip target
 * (defaults to Uno / ATmega328P).
 *
 * Results are cached under build/<sha256-of-inputs>/ : the hash covers the
 * sketch source, sibling sources in the sketch directory, the vendored core
 * version, the compiler version, the chip target, the variant, and the build
 * flags, so any edit or target switch invalidates the cache.
 *
 * Throws an Error containing the verbatim compiler output on failure.
 */
export function compileSketch(
  sketchPath: string,
  chip: ChipName = "uno",
  clockMhz: number = DEFAULT_CLOCK_MHZ
): CompileResult {
  const abs = resolve(sketchPath);
  if (!abs.endsWith(".ino")) {
    throw new Error(`ardusim compiles .ino sketches; got: ${sketchPath}`);
  }
  const target = CHIP_TARGETS[chip];
  if (target.arch !== "avr") {
    throw new Error(
      `Compilation for ${chip} (${target.mcu}) is not implemented yet. ` +
        `arm-none-eabi-g++/objcopy and a vendored Uno R4 core are required (planned).`
    );
  }
  requireTool("avr-gcc");
  requireTool("avr-objcopy");

  const fCpu = `${Math.round(clockMhz * 1_000_000)}L`;
  const flags = flagsFor(target, fCpu);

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
    flags,
    chip,
    clockMhz,
    variantDir: target.variantDir,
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
    ...flags,
    `-I${CORE_DIR}`,
    `-I${target.variantDir}`,
    `-I${EEPROM_LIB_DIR}`,
    `-I${dir}`,
    ...sources,
    "-o",
    elfPath,
  ];

  const r = run("avr-gcc", args);
  if (!r.ok) {
    throw new Error(formatCompileError(sketchPath, r.output, chip));
  }

  // Some avr-ld versions/toolchains link successfully even when .data/.bss do
  // not fit in SRAM, producing a broken binary instead of an error. Catch that
  // here so we always fail safely with a clear message.
  try {
    const usage = measureUsage(elfPath);
    const limit = CHIP_SRAM_BYTES[chip];
    if (usage.ramUsed > limit) {
      const hint =
        chip === "uno"
          ? "Try: --chip mega2560 (8 KB SRAM), or reduce global/static memory usage (large arrays, buffers, String)."
          : "Reduce global/static memory usage (large arrays, buffers, String).";
      throw new Error(
        `Sketch uses too much RAM for ${chip}: ${usage.ramUsed} bytes used, ${limit} bytes available.\n${hint}`
      );
    }
  } catch (e) {
    // Re-throw our own RAM overflow message; ignore probe failures.
    if (e instanceof Error && /too much RAM for/i.test(e.message)) throw e;
  }

  const o = run("avr-objcopy", ["-O", "ihex", elfPath, hexPath]);
  if (!o.ok) {
    throw new Error(`avr-objcopy failed:\n${o.output}`);
  }
  return { hexPath, elfPath, buildDir };
}

function formatCompileError(sketchPath: string, output: string, chip: ChipName): string {
  const ramOverflow =
    (/region [`']data[`']|section [`']\.bss[`']|section [`']\.data[`']|section [`']\.noinit[`']/i.test(
      output
    ) &&
      /not within region|will not fit in region|overflowed by/i.test(output)) ||
    /ld returned 1 exit status/i.test(output) && /region [`']data[`']/i.test(output);

  if (ramOverflow) {
    const limit = chip === "mega2560" ? "8 KB" : "2 KB";
    const hint =
      chip === "uno"
        ? "Try: --chip mega2560 (8 KB SRAM), or reduce global/static memory usage (large arrays, buffers, String)."
        : "Reduce global/static memory usage (large arrays, buffers, String).";
    return (
      `Sketch uses too much RAM for ${chip} (${limit} SRAM available).\n` +
      `${hint}\n\n` +
      `avr-gcc output:\n${output}`
    );
  }

  const flashOverflow =
    /region [`']text[`']/i.test(output) &&
    /not within region|will not fit in region|overflowed by/i.test(output);
  if (flashOverflow) {
    const limit = chip === "mega2560" ? "256 KB" : "32 KB";
    return (
      `Sketch uses too much flash for ${chip} (${limit} flash available).\n` +
      `Reduce program size or use a larger board.\n\n` +
      `avr-gcc output:\n${output}`
    );
  }

  return `avr-gcc failed to compile ${sketchPath}:\n${output}`;
}
