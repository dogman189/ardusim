/**
 * QEMU-backed chip for Renesas RA4M1 (Arduino Uno R4 Minima).
 *
 * Functional (not cycle-accurate): the real firmware ELF runs under
 * `qemu-system-arm -M arduino-uno-r4` (iory/qemu-arduino-uno-r4 fork).
 * Serial is wired via QEMU stdio (-serial stdio), and a QEMU monitor is
 * exposed on a unix socket for future GPIO polling (Task 5).
 *
 * Timing is wall-clock based: runForSimulatedMs(ms) sleeps for ms real
 * milliseconds while QEMU runs. This is intentionally NOT AVR-cycle-accurate.
 */

import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { rmSync } from "node:fs";
import { join } from "node:path";
import type { Chip, ChipOptions } from "./chip.js";

const QEMU = "qemu-system-arm";
const MACHINE = "arduino-uno-r4";
const FORK_URL = "https://github.com/iory/qemu-arduino-uno-r4";

export function hasQemuArduinoUnoR4(): boolean {
  try {
    const ver = spawnSync(QEMU, ["--version"], { encoding: "utf8" });
    if (ver.error || ver.status !== 0) return false;
    const help = spawnSync(QEMU, ["-M", "help"], { encoding: "utf8" });
    const out = `${help.stdout ?? ""}${help.stderr ?? ""}`;
    return out.includes(MACHINE);
  } catch {
    return false;
  }
}

export function ensureQemuArduinoUnoR4(): string {
  const ver = spawnSync(QEMU, ["--version"], { encoding: "utf8" });
  if (ver.error || ver.status !== 0) {
    throw new Error(
      `${QEMU} is not available on PATH.\n` +
        `The Arduino Uno R4 (Renesas RA4M1) target requires the iory/qemu-arduino-uno-r4 fork ` +
        `(provides -M ${MACHINE}):\n` +
        `  ${FORK_URL}\n` +
        `Then ensure ${QEMU} is on PATH.`
    );
  }
  const help = spawnSync(QEMU, ["-M", "help"], { encoding: "utf8" });
  const out = `${help.stdout ?? ""}${help.stderr ?? ""}`;
  if (!out.includes(MACHINE)) {
    throw new Error(
      `${QEMU} was found but does not support machine '${MACHINE}'.\n` +
        `The Arduino Uno R4 (Renesas RA4M1) target requires the iory/qemu-arduino-uno-r4 fork:\n` +
        `  ${FORK_URL}\n` +
        `Install that build and make sure its ${QEMU} is on PATH.`
    );
  }
  return QEMU;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class RenesasQemuChip implements Chip {
  private proc: ChildProcess | null = null;
  private elfPath: string | null = null;
  private serialDataCb: ((text: string) => void) | null = null;
  private pinChangeCb: ((pin: number, level: 0 | 1, simTimeMs: number) => void) | null = null;
  private simMs = 0;
  private closed = false;
  private monitorSockPath: string | null = null;
  private exitPromise: Promise<number | null> | null = null;
  private exitCode: number | null = null;
  private exitSignal: NodeJS.Signals | null = null;
  private stdoutEndPromise: Promise<void> | null = null;
  private spawnError: Error | null = null;
  private stderrBuf = "";

  constructor(_options?: ChipOptions) {}

  loadHex(_hex: string): void {
    throw new Error("Renesas RA4M1 (uno-r4) does not use Intel HEX loading; load an ELF with loadElf().");
  }

  async loadElf(elfPath: string): Promise<void> {
    ensureQemuArduinoUnoR4();
    this.elfPath = elfPath;
    this.spawnQemu(elfPath);
    // Give QEMU a brief moment to fail fast on bad ELF/machine/runtime errors.
    await sleep(200);
    this.throwIfFailed("start QEMU for this ELF");
  }

  private spawnQemu(elfPath: string): void {
    this.closeProcessSync();
    this.closed = false;
    this.exitCode = null;
    this.exitSignal = null;
    this.spawnError = null;
    this.stderrBuf = "";

    // Keep path short: macOS unix socket paths have a ~104 char limit.
    const sock = join("/tmp", `ardusim-qemu-${process.pid}-${Date.now().toString(36)}.sock`);
    this.monitorSockPath = sock;
    // Clean stale socket if somehow present.
    try { rmSync(sock, { force: true }); } catch { /* ignore */ }

    const args = [
      "-M", MACHINE,
      "-kernel", elfPath,
      "-nographic",
      "-monitor", `unix:${sock},server,nowait`,
      "-serial", "stdio",
    ];

    const proc = spawn(QEMU, args, {
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.proc = proc;

    this.exitPromise = new Promise<number | null>((resolveExit) => {
      proc.once("exit", (code, signal) => {
        if (this.proc === proc) {
          this.exitCode = code;
          this.exitSignal = signal;
          this.proc = null;
        }
        resolveExit(code);
      });
      proc.once("error", (err) => {
        if (this.proc === proc) {
          this.spawnError = err instanceof Error ? err : new Error(String(err));
          this.proc = null;
        }
        resolveExit(null);
      });
    });

    // Serial output: QEMU stdout is serial when using -serial stdio.
    proc.stdout?.on("data", (chunk: Buffer) => {
      if (this.serialDataCb && chunk.length > 0) {
        this.serialDataCb(chunk.toString("latin1"));
      }
    });
    this.stdoutEndPromise = new Promise<void>((resolveEnd) => {
      proc.stdout?.once("end", () => resolveEnd());
      proc.stdout?.once("close", () => resolveEnd());
      // If no stdout, resolve immediately.
      if (!proc.stdout) resolveEnd();
    });

    // Capture stderr for diagnostics (qemu can be noisy, but failures need context).
    proc.stderr?.on("data", (chunk: Buffer) => {
      if (this.stderrBuf.length >= 8192) return;
      const text = chunk.toString("utf8");
      this.stderrBuf += text.slice(0, 8192 - this.stderrBuf.length);
    });

    // If stdin pipe closes/errors, ignore (we may write after exit).
    proc.stdin?.on("error", () => { /* ignore */ });
  }

  async runForSimulatedMs(ms: number): Promise<void> {
    this.throwIfFailed("run firmware");
    if (this.closed || !this.proc) {
      this.simMs += Number.isFinite(ms) ? ms : 0;
      return;
    }
    if (!Number.isFinite(ms)) {
      // Unbounded: sleep in chunks until closed or process exits.
      while (!this.closed && this.proc && this.exitCode === null) {
        await sleep(50);
        this.simMs += 50;
      }
      if (!this.closed) this.throwIfFailed("run firmware");
      return;
    }
    const end = Date.now() + ms;
    // Sleep in small slices so stop/close is noticed promptly.
    while (Date.now() < end) {
      if (this.closed || !this.proc || this.exitCode !== null) break;
      const remaining = end - Date.now();
      await sleep(Math.min(20, Math.max(0, remaining)));
    }
    this.simMs += ms;
    // Surface unexpected exits (crash/bad runtime) but not intentional close.
    if (!this.closed) this.throwIfFailed("run firmware");
  }

  setPin(_pin: number, _level: 0 | 1): void {
    // GPIO input driving not implemented for QEMU backend yet (Task 5).
    throw new Error("setPin is not supported for uno-r4 (QEMU backend) yet");
  }

  getPin(_pin: number): 0 | 1 {
    // GPIO read not implemented for QEMU backend yet (Task 5).
    return 0;
  }

  peek(_addr: number): number {
    throw new Error("peek() is not supported for uno-r4 (QEMU backend)");
  }

  onSerialData(cb: (text: string) => void): void {
    this.serialDataCb = cb;
  }

  writeSerialInput(data: Uint8Array): void {
    if (!this.proc || !this.proc.stdin || this.proc.stdin.destroyed) return;
    try {
      this.proc.stdin.write(Buffer.from(data));
    } catch {
      // ignore write-after-exit
    }
  }

  onPinChange(cb: (pin: number, level: 0 | 1, simTimeMs: number) => void): void {
    this.pinChangeCb = cb;
    // Task 5 will poll GPIO via monitor and emit changes.
  }

  getSimulatedMs(): number {
    return this.simMs;
  }

  reset(): void {
    // Functional backend: restart QEMU process if we have an ELF.
    if (this.elfPath) {
      this.simMs = 0;
      this.spawnQemu(this.elfPath);
    }
  }

  private throwIfFailed(context: string): void {
    if (this.spawnError) {
      const detail = this.stderrBuf.trim();
      throw new Error(
        `Failed to ${context}: ${this.spawnError.message}` +
          (detail ? `\nqemu stderr:\n${detail}` : "") +
          `\nEnsure ${QEMU} is the iory/qemu-arduino-uno-r4 build (${FORK_URL}).`
      );
    }
    if (this.closed) return;
    if (this.exitCode !== null || this.exitSignal !== null) {
      const detail = this.stderrBuf.trim();
      const status = this.exitSignal
        ? `signal ${this.exitSignal}`
        : `exit code ${this.exitCode}`;
      throw new Error(
        `${QEMU} exited unexpectedly while trying to ${context} (${status}).` +
          (detail ? `\nqemu stderr:\n${detail}` : "\nNo stderr output captured.") +
          `\nCheck that the ELF is a valid Renesas RA4M1 image and that ${QEMU} supports -M ${MACHINE} (${FORK_URL}).`
      );
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    const proc = this.proc;
    if (!proc) {
      this.cleanupSocket();
      return;
    }
    await this.killProcess(proc);
    // Allow any buffered stdout data events to be delivered before returning.
    await Promise.race([this.stdoutEndPromise ?? Promise.resolve(), sleep(200)]);
    this.cleanupSocket();
  }

  private closeProcessSync(): void {
    const proc = this.proc;
    if (proc) {
      try { proc.kill("SIGKILL"); } catch { /* ignore */ }
      this.proc = null;
    }
    this.cleanupSocket();
  }

  private async killProcess(proc: ChildProcess): Promise<void> {
    if (proc.exitCode !== null || proc.signalCode !== null) return;
    try { proc.kill("SIGTERM"); } catch { /* ignore */ }
    // Wait briefly for graceful exit.
    const exited = await Promise.race([
      (this.exitPromise ?? Promise.resolve(null)).then(() => true).catch(() => true),
      sleep(300).then(() => false),
    ]);
    if (!exited && proc.exitCode === null && proc.signalCode === null) {
      try { proc.kill("SIGKILL"); } catch { /* ignore */ }
      await Promise.race([
        (this.exitPromise ?? Promise.resolve(null)).catch(() => null),
        sleep(300),
      ]);
    }
  }

  private cleanupSocket(): void {
    if (this.monitorSockPath) {
      try { rmSync(this.monitorSockPath, { force: true }); } catch { /* ignore */ }
      this.monitorSockPath = null;
    }
  }
}
