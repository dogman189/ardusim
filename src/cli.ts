#!/usr/bin/env node
/**
 * ardusim CLI — compile an .ino sketch and run it on a simulated target.
 *
 * AVR targets (uno/mega2560) compile with avr-gcc and run cycle-accurately
 * on avr8js (default 16 MHz). The Renesas RA4M1 target (uno-r4) compiles with
 * arm-none-eabi-g++ and runs functionally under QEMU (48 MHz) — not
 * cycle-accurate.
 *
 * Serial goes to stdout, pin traces to stderr, so
 * `ardusim run blink.ino --pins 13 2>trace.log | ...` keeps the program's
 * own output separate from the trace.
 *
 * The run loop executes in small simulated-time chunks and yields to the
 * event loop between them: runForSimulatedMs() is a tight synchronous loop,
 * so without the yield Node could not deliver SIGINT mid-chunk. With it,
 * Ctrl-C is noticed within ~one chunk of wall time, the loop unwinds, and
 * pending serial output is flushed before exit 0.
 */

import { readFileSync, existsSync, rmSync, lstatSync, readlinkSync } from "node:fs";
import { dirname, basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { compileSketch, type ChipName } from "./compile.js";
import { createChip } from "./chip.js";
import { FileEEPROMBackend } from "./eepromFile.js";
import { measureUsage, formatUsage, measureSections, formatSections, formatChart } from "./usage.js";
import { formatPinChange } from "./trace.js";
import { version } from "./version.js";

export interface ParsedArgs {
  command: "run" | "compile" | "help" | "update" | "uninstall";
  sketch?: string;
  chip: ChipName;
  clockMhz: number;
  durationSec?: number;
  pins?: number[];
  realtime: boolean;
  freshEeprom: boolean;
}

// Simulated milliseconds per run chunk. Small enough that SIGINT latency
// stays under one chunk of wall time (~10 ms at 16 MHz), large enough that
// the per-chunk event-loop yield is amortized away.
const CHUNK_SIM_MS = 50;

/**
 * Pure argument parser. Throws Errors carrying user-facing messages for
 * invalid input; main() prefixes "error: " and exits 1 for those, while
 * toolchain errors (compileSketch) surface verbatim.
 */
const DEFAULT_CLOCK_BY_CHIP: Record<ChipName, number> = {
  uno: 16,
  mega2560: 16,
  "uno-r4": 48,
};

export function parseArgs(argv: string[]): ParsedArgs {
  if (argv.length === 0 || argv.includes("--help") || argv.includes("-h")) {
    return { command: "help", chip: "uno", clockMhz: 16, realtime: false, freshEeprom: false };
  }

  const command = argv[0];
  if (command === "update" || command === "uninstall") {
    return { command, chip: "uno", clockMhz: 16, realtime: false, freshEeprom: false };
  }
  if (command !== "run" && command !== "compile") {
    throw new Error(`unknown command "${command}" (try --help)`);
  }

  let sketch: string | undefined;
  let chip: ChipName = "uno";
  let clockMhz = 16;
  let clockExplicit = false;
  let durationSec: number | undefined;
  let pinsRaw: { trimmed: string; pin: number }[] | undefined;
  let realtime = false;
  let freshEeprom = false;

  let i = 1;
  while (i < argv.length) {
    const arg = argv[i];

    if (arg === "--realtime") {
      realtime = true;
      i += 1;
      continue;
    }

    if (arg === "--fresh-eeprom") {
      freshEeprom = true;
      i += 1;
      continue;
    }

    if (arg === "--duration" || arg === "--pins" || arg === "--chip" || arg === "--clock") {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith("--")) {
        throw new Error(`${arg} requires a value`);
      }

      if (arg === "--duration") {
        const sec = Number(value);
        if (!Number.isFinite(sec) || sec <= 0) {
          throw new Error(
            `--duration must be a positive number of seconds; got "${value}"`
          );
        }
        durationSec = sec;
      } else if (arg === "--pins") {
        const parsed: { trimmed: string; pin: number }[] = [];
        for (const part of value.split(",")) {
          const trimmed = part.trim();
          const pin = Number(trimmed);
          parsed.push({ trimmed, pin });
        }
        pinsRaw = parsed;
      } else if (arg === "--clock") {
        const mhz = Number(value);
        if (!Number.isFinite(mhz) || mhz <= 0) {
          throw new Error(
            `--clock must be a positive number of MHz; got "${value}"`
          );
        }
        clockMhz = mhz;
        clockExplicit = true;
      } else {
        if (value !== "uno" && value !== "mega2560" && value !== "uno-r4") {
          throw new Error(`unknown chip "${value}" (valid: uno, mega2560, uno-r4)`);
        }
        chip = value;
      }

      i += 2;
      continue;
    }

    if (arg.startsWith("-")) {
      throw new Error(`unknown flag: ${arg}`);
    }

    if (sketch !== undefined) {
      throw new Error(
        `unexpected extra argument "${arg}" (one sketch at a time)`
      );
    }
    sketch = arg;
    i += 1;
  }

  if (sketch === undefined) {
    throw new Error(`missing sketch (usage: ardusim ${command} <sketch.ino>)`);
  }

  if (!clockExplicit) {
    clockMhz = DEFAULT_CLOCK_BY_CHIP[chip];
  }

  let pins: number[] | undefined;
  if (pinsRaw !== undefined) {
    const maxPin = chip === "mega2560" ? 69 : 13;
    const rangeLabel = chip === "mega2560" ? "D0-D69 as 0-69" : "D0-D13 as 0-13";
    const parsed: number[] = [];
    for (const { trimmed, pin } of pinsRaw) {
      // Empty parts ("13,") would parse as pin 0 via Number("") — reject.
      if (trimmed === "" || !Number.isInteger(pin) || pin < 0 || pin > maxPin) {
        throw new Error(
          `pin "${trimmed}" out of range (use ${rangeLabel}; ` +
            `analog-pin tracing is not supported in v1)`
        );
      }
      parsed.push(pin);
    }
    pins = parsed;
  }

  return { command, sketch, chip, clockMhz, durationSec, pins, realtime, freshEeprom };
}

// ---------------------------------------------------------------------------
// Flush-safe output. process.exit() truncates pending writes on piped
// streams, so every write goes through a pending counter and exit waits
// for the counter to drain.
// ---------------------------------------------------------------------------

let exiting = false;
let exitCode = 0;
let pendingWrites = 0;

function maybeExit(): void {
  if (exiting && pendingWrites === 0) {
    process.exit(exitCode);
  }
}

function writeStdout(text: string): void {
  pendingWrites += 1;
  process.stdout.write(text, () => {
    pendingWrites -= 1;
    maybeExit();
  });
}

function writeStderr(text: string): void {
  pendingWrites += 1;
  process.stderr.write(text, () => {
    pendingWrites -= 1;
    maybeExit();
  });
}

/** Stop accepting work, flush everything queued, then exit with `code`. */
function flushAndExit(code: number): void {
  exiting = true;
  exitCode = code;
  maybeExit(); // nothing pending -> exit right away
}

function printHelp(): void {
  console.log(
    `ardusim ${version} — Arduino sketches on a simulated AVR (Uno/Mega2560) or Renesas RA4M1 (Uno R4 Minima)

Usage:
  ardusim run <sketch.ino> [options]   compile, then run until --duration or Ctrl-C
  ardusim compile <sketch.ino> [--chip <name>] [--clock <mhz>]  compile and print the firmware path
  ardusim update                       update ardusim to the latest installed ref
  ardusim uninstall                    remove the ardusim install and symlink
  ardusim help | --help | -h           show this help
  ardusim --version | -V               print the version

Options:
  --chip <name>      target chip: uno (ATmega328P, default), mega2560 (ATmega2560),
                     or uno-r4 (Renesas RA4M1 / Arduino Uno R4 Minima, functional QEMU-backed)
  --clock <mhz>      CPU clock in MHz (default: 16 MHz for uno/mega2560, 48 MHz for uno-r4)

Run options:
  --duration <sec>   stop after this many simulated seconds (default: unbounded)
  --pins <list>      trace pin transitions to stderr, e.g. --pins 13 or 9,13
                     (uno/uno-r4: D0-D13 as 0-13; mega2560: D0-D69 as 0-69; analog pins not in v1)
  --realtime         throttle the simulation to wall clock
  --fresh-eeprom     start from a blank EEPROM and save nothing at exit (Uno/Mega2560)

Serial output goes to stdout; pin traces go to stderr.

Timing: AVR (uno/mega2560) is cycle-accurate simulated chip time — millis()/delay()
never consult the wall clock. uno-r4 (Renesas RA4M1) is functional (QEMU-backed),
not cycle-accurate; it targets correct behavior, not AVR-style cycle timing.

While running, text you type (or pipe to stdin) is fed to the sketch's
Serial input at its baud rate; Enter sends the line. Bytes typed before
Serial.begin() arrive once the sketch listens. On a terminal, a > prompt
marks each line you type; piped input gets no prompt.`
  );
}

async function runSketch(args: ParsedArgs): Promise<void> {
  const compiled = compileSketch(args.sketch!, args.chip, args.clockMhz);
  // EEPROM persistence: <sketch>.eeprom beside the sketch — loaded if it
  // exists, saved at graceful exit (see the save rule below). --fresh-eeprom
  // starts blank and saves nothing: pure scratch, zero side effects.
  // Renesas RA4M1 (uno-r4) data flash is not modeled in v1: no EEPROM file.
  const isRenesas = args.chip === "uno-r4";
  const eepromPath = join(dirname(args.sketch!), `${basename(args.sketch!, ".ino")}.eeprom`);
  const eepromBackend = isRenesas || args.freshEeprom
    ? undefined
    : args.chip === "mega2560"
      ? new FileEEPROMBackend(eepromPath, 4096)
      : new FileEEPROMBackend(eepromPath);
  const chip = createChip({
    chip: args.chip,
    eepromBackend,
    clockHz: args.clockMhz * 1_000_000,
  });
  if (isRenesas) {
    if (!chip.loadElf) {
      throw new Error("Internal error: uno-r4 chip backend does not support loadElf()");
    }
    await chip.loadElf(compiled.elfPath);
  } else {
    chip.loadHex(readFileSync(compiled.hexPath, "utf8"));
  }

  // Startup footprint: the flash and RAM the sketch occupies on the chip,
  // then the loaded ELF sections and the memory each one lives in, then the
  // utilization chart — one bar per memory space. Best-effort: a failed
  // probe warns on one line and the run continues; a diagnostic never
  // blocks the sketch's own output.
  // AVR only: usage/section tools are avr-size based; renesas is functional/QEMU.
  if (!isRenesas) try {
    const sizing =
      args.chip === "mega2560" ? { flashBytes: 262144, sramBytes: 8192 } : undefined;
    const sections = measureSections(compiled.elfPath);
    const banner = formatUsage(measureUsage(compiled.elfPath), sizing);
    const breakdown = formatSections(sections);
    const chart = formatChart(sections, sizing);
    writeStderr(`${banner}\n${breakdown}\n${chart}\n`);
  } catch (e) {
    writeStderr(`could not measure memory usage: ${messageOf(e)}\n`);
  }

  const tracedPins = new Set(args.pins ?? []);
  let serialBuffer = "";

  // Serial arrives one character at a time; buffer it and flush per chunk
  // so piped output arrives in readable chunks instead of per-byte syscalls.
  chip.onSerialData((text) => {
    serialBuffer += text;
  });
  chip.onPinChange((pin, level, simTimeMs) => {
    if (tracedPins.has(pin)) {
      writeStderr(formatPinChange(pin, level, simTimeMs) + "\n");
    }
  });

  // Typed (or piped) stdin feeds the sketch's Serial input: raw bytes pass
  // through undecoded — the chip's FIFO paces them into the emulated USART
  // at the sketch's baud rate. On a terminal, a "> " prompt sits where the
  // user types — the kernel echoes their line onto it — and is redrawn after
  // each line's response flushes. Piped stdin gets no prompt: output stays
  // byte-for-byte identical to running without stdin. EOF is a no-op (the
  // run continues until --duration or Ctrl-C).
  const ttyPrompt = process.stdin.isTTY === true;
  let fedSincePrompt = false; // stdin fed since the last "> " draw
  let promptPending = false; // the last thing drawn was a bare "> "

  const onStdinData = (chunk: Buffer): void => {
    chip.writeSerialInput(chunk);
    if (ttyPrompt) fedSincePrompt = true;
  };
  process.stdin.on("data", onStdinData);

  if (ttyPrompt) {
    writeStdout("> ");
    promptPending = true;
  }

  const targetMs = args.durationSec === undefined ? Infinity : args.durationSec * 1000;

  let stopped = false;
  const onSigint = (): void => {
    stopped = true;
  };
  process.on("SIGINT", onSigint);

  try {
    while (!stopped && chip.getSimulatedMs() < targetMs) {
      const chunkMs = Math.min(CHUNK_SIM_MS, targetMs - chip.getSimulatedMs());
      const wallStart = performance.now();

      await chip.runForSimulatedMs(chunkMs);

      if (serialBuffer !== "") {
        const lineComplete = serialBuffer.endsWith("\n");
        writeStdout(serialBuffer);
        serialBuffer = "";
        promptPending = false;
        // Redraw the prompt once a fed line's response has fully echoed (it
        // ends with a newline), so the next typed line lands on a fresh
        // prompt. A sketch that never echoes gets no redraw — the documented
        // trade-off of the prompt model.
        if (ttyPrompt && fedSincePrompt && lineComplete) {
          writeStdout("> ");
          fedSincePrompt = false;
          promptPending = true;
        }
      }

      if (args.realtime) {
        // Pace the simulation to wall clock: 1 ms of simulated chip time takes
        // 1 ms of wall time. The engine runs several times faster than real
        // time at 16 MHz, so this pacing sleep is what makes --realtime
        // observable.
        const elapsed = performance.now() - wallStart;
        if (chunkMs > elapsed) {
          await new Promise((resolve) => setTimeout(resolve, chunkMs - elapsed));
        }
      }

      // Always yield between chunks: gives a pending SIGINT a chance to be
      // delivered before the next synchronous burst.
      await new Promise((resolve) => setImmediate(resolve));
    }

  } finally {
    process.removeListener("SIGINT", onSigint);
    process.stdin.removeListener("data", onStdinData);
    await chip.close?.();
  }

  // Flush anything that arrived after the last chunk (or during the final
  // one): the SIGINT contract is "flush pending serial, then exit 0".
  if (serialBuffer !== "") {
    writeStdout(serialBuffer);
    serialBuffer = "";
  }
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
}

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function runInstaller(action: "update" | "uninstall"): never {
  const home = process.env.ARDUSIM_HOME ?? join(process.env.HOME ?? "", ".ardusim");
  const candidates = [join(ROOT, "install.sh"), join(home, "install.sh")];
  const installer = candidates.find((p) => existsSync(p));
  if (installer) {
    const r = spawnSync("bash", [installer, action], { stdio: "inherit" });
    if (r.error) {
      console.error(`error: failed to run installer: ${r.error.message}`);
      process.exit(1);
    }
    process.exit(r.status ?? 1);
  }

  // Fallback for installs without a bundled installer (should be rare): handle
  // uninstall directly for the default location; update requires the installer.
  const bin = process.env.ARDUSIM_BIN_DIR ?? join(process.env.HOME ?? "", ".local", "bin");
  const link = join(bin, "ardusim");

  if (action === "uninstall") {
    let removedHome = false;
    let removedLink = false;
    if (existsSync(link)) {
      try {
        const st = lstatSync(link);
        if (st.isSymbolicLink()) {
          const target = readlinkSync(link);
          if (target.startsWith(home + "/") || target === home) {
            rmSync(link, { force: true });
            removedLink = true;
          } else {
            console.error(`warning: ${link} points to ${target} (not ${home}); leaving it in place`);
          }
        } else {
          console.error(`warning: ${link} exists but is not a symlink; leaving it in place`);
        }
      } catch {
        // ignore unreadable link state
      }
    }
    if (existsSync(home)) { rmSync(home, { recursive: true, force: true }); removedHome = true; }
    if (removedHome || removedLink) {
      const parts: string[] = [];
      if (removedHome) parts.push(home);
      if (removedLink) parts.push(link);
      console.log(`uninstalled ardusim (removed ${parts.join(" and ")})`);
    } else {
      console.log("ardusim: nothing to uninstall");
    }
    process.exit(0);
  }

  console.error("error: update requires install.sh; re-run the installer:");
  console.error("  curl -fsSL https://raw.githubusercontent.com/dogman189/ardusim/2026-12-31-ardusim/install.sh | bash");
  process.exit(1);
}

function messageOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);

  // --version is intercepted here rather than in parseArgs so the
  // ParsedArgs command union stays exactly run | compile | help.
  if (argv.includes("--version") || argv.includes("-V")) {
    console.log(version);
    return;
  }

  let args: ParsedArgs;
  try {
    args = parseArgs(argv);
  } catch (e) {
    // Usage errors get the "error: " prefix the CLI promises.
    console.error(`error: ${messageOf(e)}`);
    process.exit(1);
  }

  try {
    switch (args.command) {
      case "help":
        printHelp();
        break;
      case "update":
      case "uninstall":
        runInstaller(args.command);
        break;
      case "compile": {
        const compiled = compileSketch(args.sketch!, args.chip, args.clockMhz);
        // AVR emits Intel HEX (loaded by avr8js); uno-r4 runs the ELF under QEMU.
        console.log(args.chip === "uno-r4" ? compiled.elfPath : compiled.hexPath);
        break;
      }
      case "run":
        await runSketch(args); // ends in flushAndExit(0)
        break;
    }
  } catch (e) {
    // Toolchain/sketch failures — including verbatim avr-gcc output — print
    // as-is: no stack trace, no prefix (design requirement, task 2).
    console.error(messageOf(e));
    process.exit(1);
  }
}

await main();
