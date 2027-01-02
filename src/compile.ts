/**
 * Compile pipeline: .ino sketch -> toolchain -> ELF (+ HEX), cached by
 * content hash. Compiler errors surface verbatim (design requirement, not a
 * stack trace).
 *
 * AVR targets (uno/mega2560): avr-gcc -> Intel HEX for avr8js.
 * Renesas RA4M1 (uno-r4): arm-none-eabi-g++ -> ELF for QEMU arduino-uno-r4.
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
const RENESAS_CORE_DIR = join(ROOT, "vendor", "arduino-renesas-uno-r4", "cores", "arduino");
const RENESAS_VARIANTS_DIR = join(ROOT, "vendor", "arduino-renesas-uno-r4", "variants");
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
    variantDir: join(RENESAS_VARIANTS_DIR, "MINIMA"),
    fcpu: "48000000L",
    defaultClockMhz: 48,
    sramBytes: 262144,
    gcc: "arm-none-eabi-g++",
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
function avrFlagsFor(target: ChipTarget, fCpu: string): string[] {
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

function armCommonFlags(fCpu: string): string[] {
  return [
    "-mcpu=cortex-m4",
    "-mthumb",
    "-mfloat-abi=hard",
    "-mfpu=fpv4-sp-d16",
    "-Os",
    "-Wall",
    "-ffunction-sections",
    "-fdata-sections",
    `-DF_CPU=${fCpu}`,
    "-DARDUINO_UNOR4_MINIMA",
    "-DARDUINO_ARCH_RENESAS",
    "-DARDUINO_ARCH_RENESAS_UNO",
    "-DARDUINO=10607",
    "-D_RA_CORE=CM4",
    "-D_RENESAS_RA_",
    // NO_USB maps Serial -> UART (_UART1_, SCI9) in ArduinoCore-renesas.
    // The QEMU arduino-uno-r4 machine wires SCI9 to stdio.
    "-DNO_USB",
  ];
}

function armCxxFlags(fCpu: string): string[] {
  return [...armCommonFlags(fCpu), "-fno-use-cxa-atexit", "-fno-rtti", "-fno-exceptions"];
}

function armLinkFlags(fCpu: string): string[] {
  return [
    ...armCommonFlags(fCpu),
    "-Wl,--gc-sections",
    // nosys specs for bare-metal newlib; link-affecting, so keep in hashed flags.
    "--specs=nosys.specs",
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

function requireTool(cmd: string, installHint: string): void {
  const r = run(cmd, ["--version"]);
  if (!r.ok) {
    throw new Error(
      `${cmd} is not available on PATH.\n` +
        `${installHint}\n` +
        (r.output ? `Details:\n${r.output}` : "")
    );
  }
}

/** Recursively collect files under `dir` whose extension is in `extensions`. */
function collectSources(dir: string, extensions: string[], excludeDirs: string[] = []): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (excludeDirs.includes(entry.name)) continue;
      found.push(...collectSources(full, extensions, excludeDirs));
    } else if (extensions.some((ext) => entry.name.endsWith(ext))) {
      found.push(full);
    }
  }
  return found.sort();
}

function collectIncludeDirs(dir: string): string[] {
  const dirs = new Set<string>();
  function walk(d: string): void {
    let entries;
    try {
      entries = readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = join(d, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.name.endsWith(".h") || entry.name.endsWith(".hpp")) {
        dirs.add(d);
      }
    }
  }
  walk(dir);
  return [...dirs].sort();
}

/**
 * Compile a .ino sketch for the selected chip target.
 *
 * AVR (uno/mega2560): avr-gcc -> Intel HEX (+ ELF), cycle-accurate avr8js.
 * Renesas (uno-r4): arm-none-eabi-g++ -> ELF (+ HEX) for QEMU arduino-uno-r4.
 *
 * Results are cached under build/<sha256-of-inputs>/ : the hash covers the
 * sketch source, sibling sources in the sketch directory, the vendored core
 * identity/version, the compiler version, the chip target, arch, the variant,
 * and the build flags, so any edit or target/flag switch invalidates the cache.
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
  if (target.arch === "arm") {
    return compileRenesasSketch(abs, target, chip, clockMhz);
  }
  return compileAvrSketch(abs, target, chip, clockMhz);
}

function compileAvrSketch(
  abs: string,
  target: ChipTarget,
  chip: ChipName,
  clockMhz: number
): CompileResult {
  requireTool(
    "avr-gcc",
    "One-time setup (macOS): brew tap osx-cross/avr && brew trust osx-cross/avr && brew install avr-gcc"
  );
  requireTool(
    "avr-objcopy",
    "One-time setup (macOS): brew tap osx-cross/avr && brew trust osx-cross/avr && brew install avr-gcc"
  );

  const fCpu = `${Math.round(clockMhz * 1_000_000)}L`;
  const flags = avrFlagsFor(target, fCpu);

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
    arch: target.arch,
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
    throw new Error(formatCompileError(abs, r.output, chip));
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

function compileRenesasSketch(
  abs: string,
  target: ChipTarget,
  chip: ChipName,
  clockMhz: number
): CompileResult {
  const armHint =
    "Install the ARM GNU toolchain (arm-none-eabi-gcc/g++/objcopy). " +
    "macOS: brew install --cask gcc-arm-embedded (or the arm-none-eabi-gcc formula).";
  requireTool("arm-none-eabi-g++", armHint);
  requireTool("arm-none-eabi-gcc", armHint);
  requireTool("arm-none-eabi-objcopy", armHint);

  const variantDir = target.variantDir!;
  const fCpu = `${Math.round(clockMhz * 1_000_000)}L`;
  const cFlags = armCommonFlags(fCpu);
  const cxxFlags = armCxxFlags(fCpu);
  const linkFlags = armLinkFlags(fCpu);

  const dir = dirname(abs);
  const base = basename(abs, ".ino");

  const sketchSource = readFileSync(abs, "utf8");
  const siblings = readdirSync(dir)
    .filter((f) => /\.(c|cpp|h|hpp)$/.test(f))
    .sort();

  // Core identity for cache invalidation (vendored real ArduinoCore-renesas).
  const coreVersionFile = join(ROOT, "vendor", "arduino-renesas-uno-r4", "VERSION");
  const coreVersion = existsSync(coreVersionFile)
    ? readFileSync(coreVersionFile, "utf8")
    : "arduino-renesas-uno-r4-vendored";
  const gccVersion = run("arm-none-eabi-g++", ["--version"]);
  const gccCVersion = run("arm-none-eabi-gcc", ["--version"]);

  // Linker script identity matters (reset vector / memory layout).
  const ldScript = join(variantDir, "fsp.ld");
  const memRegions = join(variantDir, "memory_regions.ld");
  if (!existsSync(ldScript)) {
    throw new Error(`Renesas linker script missing: ${ldScript}`);
  }
  if (!existsSync(memRegions)) {
    throw new Error(`Renesas memory regions linker script missing: ${memRegions}`);
  }
  const ldScriptContent = readFileSync(ldScript, "utf8");
  const memRegionsContent = readFileSync(memRegions, "utf8");

  const libfsp = join(variantDir, "libs", "libfsp.a");
  if (!existsSync(libfsp)) {
    throw new Error(
      `Renesas FSP library missing: ${libfsp}\n` +
        `Expected the vendored ArduinoCore-renesas MINIMA libfsp.a.`
    );
  }
  const libfspContentHash = createHash("sha256").update(readFileSync(libfsp)).digest("hex");

  const payload = JSON.stringify({
    arch: target.arch,
    toolchain: "arm-none-eabi",
    sketch: sketchSource,
    siblings: siblings.map((f) => readFileSync(join(dir, f), "utf8")),
    coreVersion,
    gccVersion: gccVersion.output,
    gccCVersion: gccCVersion.output,
    cFlags,
    cxxFlags,
    linkFlags,
    chip,
    clockMhz,
    variantDir,
    ldScript: ldScriptContent,
    memRegions: memRegionsContent,
    libfsp: libfspContentHash,
  });
  const hash = createHash("sha256").update(payload).digest("hex").slice(0, 16);

  const buildDir = join(ROOT, "build", hash);
  const hexPath = join(buildDir, "sketch.hex");
  const elfPath = join(buildDir, "sketch.elf");

  // Cache hit: ELF is the primary artifact for QEMU (-kernel).
  if (existsSync(elfPath)) {
    return { hexPath, elfPath, buildDir };
  }

  mkdirSync(buildDir, { recursive: true });
  const cppPath = join(buildDir, `${base}.cpp`);
  writeFileSync(cppPath, preprocessIno(sketchSource));

  // Real ArduinoCore-renesas sources. Exclude USB/tinyusb/cm_backtrace: we
  // build with -DNO_USB so Serial maps to UART (SCI9) for QEMU stdio, and the
  // USB stack pulls in tinyusb deps not needed for this functional target.
  // Also exclude api/PluggableUSB.cpp (USB-facing; not needed for NO_USB/UART).
  const coreSources = collectSources(RENESAS_CORE_DIR, CORE_EXTENSIONS, [
    "usb",
    "tinyusb",
    "cm_backtrace",
  ]).filter((p) => !p.endsWith(join("api", "PluggableUSB.cpp")));
  const variantSources = collectSources(variantDir, CORE_EXTENSIONS, ["includes", "libs", "tmp_gen_c_files"]);
  // FSP startup in libfsp.a calls main(); the Arduino Renesas core provides
  // hal_entry() but the generated main.c provides main() -> hal_entry().
  // common_data.c/pin_data.c provide IO port config symbols (g_ioport_ctrl, etc.).
  const generatedSources = collectSources(join(variantDir, "tmp_gen_c_files"), CORE_EXTENSIONS);

  const sources = [
    cppPath,
    ...siblings
      .filter((f) => /\.(c|cpp)$/.test(f))
      .map((f) => join(dir, f)),
    ...coreSources,
    ...variantSources,
    ...generatedSources,
  ];

  const shimDir = join(ROOT, "vendor", "arduino-renesas-uno-r4", "shim");
  const includeDirs = [
    shimDir,
    RENESAS_CORE_DIR,
    join(RENESAS_CORE_DIR, "api"),
    join(RENESAS_CORE_DIR, "api", "deprecated-avr-comp"),
    variantDir,
    join(variantDir, "includes"),
    ...collectIncludeDirs(join(variantDir, "includes")),
    dir,
  ];
  // Deduplicate while preserving order.
  const seen = new Set<string>();
  const uniqueIncludes = includeDirs.filter((d) => {
    if (seen.has(d)) return false;
    seen.add(d);
    return existsSync(d);
  });

  const includeArgs = uniqueIncludes.map((d) => `-I${d}`);

  // Compile each source separately: C with gcc, C++ with g++, then link with g++.
  // This avoids compiling C as C++ and keeps link semantics explicit.
  const objects: string[] = [];
  for (let i = 0; i < sources.length; i++) {
    const src = sources[i]!;
    const ext = src.endsWith(".cpp") ? ".cpp" : src.endsWith(".S") ? ".S" : ".c";
    const obj = join(buildDir, `obj_${String(i).padStart(4, "0")}_${basename(src)}.o`);
    const compiler = ext === ".cpp" ? "arm-none-eabi-g++" : "arm-none-eabi-gcc";
    const compileArgs = [
      ...(ext === ".cpp" ? cxxFlags : cFlags),
      ...includeArgs,
      "-c",
      src,
      "-o",
      obj,
    ];
    const cr = run(compiler, compileArgs);
    if (!cr.ok) {
      throw new Error(formatArmCompileError(abs, cr.output, chip));
    }
    objects.push(obj);
  }

  // Link: g++ driver for C++ runtime/newlib integration. Linker script sets
  // RA4M1 memory layout (reset vector at 0x4000). Do NOT use --whole-archive
  // to avoid duplicate-symbol ownership conflicts with compiled core objects.
  const linkArgs = [
    ...linkFlags,
    ...objects,
    `-T${ldScript}`,
    `-L${variantDir}`,
    libfsp,
    "-o",
    elfPath,
  ];

  const r = run("arm-none-eabi-g++", linkArgs);
  if (!r.ok) {
    throw new Error(formatArmCompileError(abs, r.output, chip));
  }

  // HEX is optional (QEMU loads ELF) but useful for parity with AVR result shape.
  const o = run("arm-none-eabi-objcopy", ["-O", "ihex", elfPath, hexPath]);
  if (!o.ok) {
    // Don't fail the build if objcopy can't produce HEX; ELF is the real artifact.
    // Still leave hexPath in result (caller may check existence).
  }

  return { hexPath, elfPath, buildDir };
}

function formatArmCompileError(sketchPath: string, output: string, chip: ChipName): string {
  const ramOverflow =
    (/region [`'](?:RAM|ram)[`']|section [`']\.bss[`']|section [`']\.data[`']/i.test(output) &&
      /overflowed|will not fit in region|not within region/i.test(output)) ||
    /ld returned 1 exit status/i.test(output) && /region [`']RAM[`']/i.test(output);
  if (ramOverflow) {
    return (
      `Sketch uses too much RAM for ${chip}.\n` +
      `Reduce global/static memory usage (large arrays, buffers, String).\n\n` +
      `arm-none-eabi-g++ output:\n${output}`
    );
  }
  const flashOverflow =
    /region [`'](?:FLASH|ROM)[`']/i.test(output) &&
    /overflowed|will not fit in region|not within region/i.test(output);
  if (flashOverflow) {
    return (
      `Sketch uses too much flash for ${chip}.\n` +
      `Reduce program size.\n\n` +
      `arm-none-eabi-g++ output:\n${output}`
    );
  }
  return `arm-none-eabi-g++ failed to compile ${sketchPath} (target ${chip}):\n${output}`;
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
