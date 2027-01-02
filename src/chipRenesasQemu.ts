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
import { existsSync, rmSync } from "node:fs";
import { createConnection, type Socket } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Chip, ChipOptions } from "./chip.js";
import { RA_PCNTR1_OFFSET, raPortBase, unoR4PinMap } from "./pinsUnoR4.js";

const QEMU = "qemu-system-arm";
const MACHINE = "arduino-uno-r4";
const FORK_URL = "https://github.com/iory/qemu-arduino-uno-r4";

function qemuCandidatePaths(): string[] {
  const home = process.env.ARDUSIM_HOME || join(homedir(), ".ardusim");
  const binDir = process.env.ARDUSIM_BIN_DIR || join(homedir(), ".local", "bin");
  const candidates = [
    QEMU, // PATH
    join(home, "tools", "qemu-arduino-uno-r4", "current", "bin", QEMU),
    join(home, "bin", QEMU),
    join(binDir, "qemu-system-arm-arduino-uno-r4"),
  ];
  // Deduplicate while preserving order.
  return [...new Set(candidates)];
}

function qemuSupportsMachine(bin: string): "yes" | "no" | "missing" {
  try {
    const ver = spawnSync(bin, ["--version"], { encoding: "utf8" });
    if (ver.error || ver.status !== 0) return "missing";
    const help = spawnSync(bin, ["-M", "help"], { encoding: "utf8" });
    const out = `${help.stdout ?? ""}${help.stderr ?? ""}`;
    return out.includes(MACHINE) ? "yes" : "no";
  } catch {
    return "missing";
  }
}

export function resolveQemuSystemArm(): string | null {
  for (const bin of qemuCandidatePaths()) {
    if (qemuSupportsMachine(bin) === "yes") return bin;
  }
  return null;
}

export function hasQemuArduinoUnoR4(): boolean {
  return resolveQemuSystemArm() !== null;
}

export function ensureQemuArduinoUnoR4(): string {
  let sawAny = false;
  for (const bin of qemuCandidatePaths()) {
    const status = qemuSupportsMachine(bin);
    if (status === "yes") return bin;
    if (status === "no") sawAny = true;
  }
  if (sawAny) {
    throw new Error(
      `${QEMU} was found but does not support machine '${MACHINE}'.\n` +
        `The Arduino Uno R4 (Renesas RA4M1) target requires the iory/qemu-arduino-uno-r4 fork:\n` +
        `  ${FORK_URL}\n` +
        `Install that build (or re-run ardusim install/update) and make sure its ${QEMU} is available.`
    );
  }
  throw new Error(
    `${QEMU} is not available on PATH.\n` +
      `The Arduino Uno R4 (Renesas RA4M1) target requires the iory/qemu-arduino-uno-r4 fork ` +
      `(provides -M ${MACHINE}):\n` +
      `  ${FORK_URL}\n` +
      `Install that build (or re-run ardusim install/update), then ensure ${QEMU} is on PATH.`
  );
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
  private qemuBin: string = QEMU;

  // QEMU HMP monitor (unix socket) used for GPIO polling.
  private monitorSocket: Socket | null = null;
  private monitorBuf = "";
  private monitorPending: {
    resolve: (s: string) => void;
    reject: (e: Error) => void;
    timer: NodeJS.Timeout;
  } | null = null;
  private monitorConnectPromise: Promise<void> | null = null;
  private monitorConnecting = false;
  private monitorQueue: Promise<unknown> = Promise.resolve();
  private pinLevels = new Map<number, 0 | 1>();

  constructor(_options?: ChipOptions) {}

  loadHex(_hex: string): void {
    throw new Error("Renesas RA4M1 (uno-r4) does not use Intel HEX loading; load an ELF with loadElf().");
  }

  async loadElf(elfPath: string): Promise<void> {
    this.qemuBin = ensureQemuArduinoUnoR4();
    this.elfPath = elfPath;
    this.spawnQemu(elfPath);
    // Give QEMU a brief moment to fail fast on bad ELF/machine/runtime errors.
    await sleep(200);
    this.throwIfFailed("start QEMU for this ELF");
    // Establish initial GPIO baseline (no transition events emitted).
    await this.pollPinsSafe();
  }

  private spawnQemu(elfPath: string): void {
    this.closeProcessSync();
    this.closed = false;
    this.exitCode = null;
    this.exitSignal = null;
    this.spawnError = null;
    this.stderrBuf = "";
    this.pinLevels.clear();
    this.monitorQueue = Promise.resolve();

    // Keep path short: macOS unix socket paths have a ~104 char limit.
    const sock = join("/tmp", `ardusim-qemu-${process.pid}-${Date.now().toString(36)}.sock`);
    this.monitorSockPath = sock;
    // Clean stale socket if somehow present.
    try { rmSync(sock, { force: true }); } catch { /* ignore */ }

    // iory/qemu-arduino-uno-r4 serial mapping:
    //   serial0 = SCI9, serial1 = SCI2 (D0/D1, "Serial1"), serial2 = SCI1.
    // Our vendored MINIMA core maps Serial (NO_USB) to _UART1_ on pins D0/D1
    // (SCI2). Route SCI2 (serial1) to stdio so sketch Serial output is visible.
    //
    // -icount shift=4,sleep=on paces the guest at roughly 48 MHz (16 ns per
    // instruction), matching real Uno R4 timing. Without it QEMU runs at host
    // speed, making sketches appear to run unrealistically fast.
    const args = [
      "-M", MACHINE,
      "-kernel", elfPath,
      "-nographic",
      "-icount", "shift=4,sleep=on",
      "-monitor", `unix:${sock},server,nowait`,
      "-serial", "null",
      "-serial", "stdio",
    ];

    const proc = spawn(this.qemuBin, args, {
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
        await this.pollPinsSafe();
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
    // Poll GPIO at chunk boundary so --pins tracing sees transitions.
    await this.pollPinsSafe();
    // Surface unexpected exits (crash/bad runtime) but not intentional close.
    if (!this.closed) this.throwIfFailed("run firmware");
  }

  setPin(_pin: number, _level: 0 | 1): void {
    // GPIO input driving not implemented for QEMU backend yet (Task 5).
    throw new Error("setPin is not supported for uno-r4 (QEMU backend) yet");
  }

  getPin(pin: number): 0 | 1 {
    if (!Number.isInteger(pin) || pin < 0 || pin >= unoR4PinMap.length) {
      throw new Error(`invalid pin ${pin} (Uno R4 pins are 0-${unoR4PinMap.length - 1})`);
    }
    // Returns the last polled GPIO output level (PODR). Updated at chunk
    // boundaries during runForSimulatedMs() via the QEMU monitor.
    return this.pinLevels.get(pin) ?? 0;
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
    // GPIO transitions are emitted by pollPins() at run chunk boundaries.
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

  private drainMonitor(): void {
    if (!this.monitorPending) return;
    const promptIdx = this.monitorBuf.indexOf("(qemu)");
    if (promptIdx < 0) return;
    // Consume through the prompt (and trailing space/newline if present).
    const end = promptIdx + "(qemu)".length;
    const chunk = this.monitorBuf.slice(0, end);
    this.monitorBuf = this.monitorBuf.slice(end);
    const p = this.monitorPending;
    this.monitorPending = null;
    clearTimeout(p.timer);
    p.resolve(chunk);
  }

  private waitForMonitorPrompt(timeoutMs: number): Promise<string> {
    if (this.monitorPending) {
      return Promise.reject(new Error("qemu monitor command already in flight"));
    }
    return new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.monitorPending?.timer === timer) {
          // Desynced: a late response may arrive after timeout. Drop the whole
          // monitor connection/buffer so stale data cannot be parsed as the
          // next command's reply.
          this.dropMonitorConnection(new Error("qemu monitor timeout"));
        }
      }, timeoutMs);
      this.monitorPending = { resolve, reject, timer };
      this.drainMonitor();
    });
  }

  private async ensureMonitorConnected(): Promise<boolean> {
    if (this.closed || !this.monitorSockPath) return false;
    if (this.monitorSocket && !this.monitorSocket.destroyed) return true;
    if (this.monitorConnectPromise) {
      try { await this.monitorConnectPromise; } catch { return false; }
      return !!this.monitorSocket && !this.monitorSocket.destroyed;
    }
    const sockPath = this.monitorSockPath;
    this.monitorConnecting = true;
    const connectPromise = (async () => {
      const s = createConnection(sockPath);
      s.setEncoding("utf8");
      await new Promise<void>((resolve, reject) => {
        const onErr = (e: Error) => { try { s.destroy(); } catch { /* ignore */ } reject(e); };
        s.once("error", onErr);
        s.once("connect", () => { s.removeListener("error", onErr); resolve(); });
      });
      s.on("data", (chunk: string) => {
        this.monitorBuf += chunk;
        this.drainMonitor();
      });
      s.on("error", (err) => {
        if (this.monitorSocket !== s) return;
        this.dropMonitorConnection(err instanceof Error ? err : new Error(String(err)));
      });
      s.on("close", () => {
        if (this.monitorSocket !== s) return;
        this.dropMonitorConnection(new Error("qemu monitor socket closed"));
      });
      this.monitorSocket = s;
      this.monitorBuf = "";
      // Consume initial QEMU monitor banner/prompt.
      try {
        await this.waitForMonitorPrompt(1500);
      } catch {
        // If banner/prompt wait timed out, dropMonitorConnection() already
        // cleared socket+buffer. Leave connect as failed so caller can retry.
        if (!this.monitorSocket || this.monitorSocket.destroyed) {
          throw new Error("qemu monitor banner/prompt not received");
        }
      }
    })();
    this.monitorConnectPromise = connectPromise;
    try {
      await connectPromise;
      return !!this.monitorSocket && !this.monitorSocket.destroyed;
    } catch {
      if (this.monitorSocket && this.monitorSocket.destroyed) this.monitorSocket = null;
      return false;
    } finally {
      this.monitorConnecting = false;
      if (this.monitorConnectPromise === connectPromise && (!this.monitorSocket || this.monitorSocket.destroyed)) {
        this.monitorConnectPromise = null;
      }
    }
  }

  private async monitorCommand(cmd: string, timeoutMs = 1500): Promise<string> {
    const run = async (): Promise<string> => {
      const ok = await this.ensureMonitorConnected();
      if (!ok || !this.monitorSocket || this.monitorSocket.destroyed) {
        throw new Error("qemu monitor not connected");
      }
      const s = this.monitorSocket;
      const replyPromise = this.waitForMonitorPrompt(timeoutMs);
      try {
        s.write(cmd + "\n");
      } catch (err) {
        const e = err instanceof Error ? err : new Error(String(err));
        // Write failed: clear the orphaned prompt wait and drop the desynced
        // connection so stale buffer data cannot be parsed later.
        this.dropMonitorConnection(e);
        await replyPromise.catch(() => undefined);
        throw e;
      }
      return await replyPromise;
    };
    const queued = this.monitorQueue.then(run, run);
    // Keep queue alive even if this command fails.
    this.monitorQueue = queued.then(() => undefined, () => undefined);
    return queued;
  }

  private static parseXpWord(output: string): number | null {
    // Typical line: "0000000040040020: 0x00010001" (address: value)
    // Be robust to echoed command / extra whitespace.
    for (const line of output.split(/\r?\n/)) {
      const m = line.match(/:\s*(0x[0-9a-fA-F]+)\b/);
      if (m) {
        const v = Number.parseInt(m[1], 16);
        if (Number.isFinite(v)) return v >>> 0;
      }
    }
    return null;
  }

  private async readWordPhys(addr: number): Promise<number | null> {
    try {
      const out = await this.monitorCommand(`xp /1wx 0x${addr.toString(16)}`);
      return RenesasQemuChip.parseXpWord(out);
    } catch {
      return null;
    }
  }

  private async pollPinsSafe(): Promise<void> {
    try {
      await this.pollPins();
    } catch {
      // GPIO polling is best-effort; never break serial/timing.
    }
  }

  private async pollPins(): Promise<void> {
    if (this.closed) return;
    // No callback and no cached reads needed? Still cache so getPin() works.
    // Poll all ports used by the Uno R4 pin map.
    const ports = new Set<number>();
    for (const p of unoR4PinMap) ports.add(p.port);
    const portValues = new Map<number, number>();
    for (const port of ports) {
      const addr = raPortBase(port) + RA_PCNTR1_OFFSET;
      const val = await this.readWordPhys(addr);
      if (val !== null) portValues.set(port, val);
    }
    if (portValues.size === 0) return;

    for (let pin = 0; pin < unoR4PinMap.length; pin++) {
      const { port, bit } = unoR4PinMap[pin];
      const reg = portValues.get(port);
      if (reg === undefined) continue;
      // PODR is the upper 16 bits of PCNTR1 (output data register).
      const level: 0 | 1 = ((reg >>> (16 + bit)) & 1) ? 1 : 0;
      const prev = this.pinLevels.get(pin);
      if (prev === level) continue;
      this.pinLevels.set(pin, level);
      if (prev !== undefined && this.pinChangeCb) {
        this.pinChangeCb(pin, level, this.simMs);
      } else if (prev === undefined) {
        // First observation: record baseline. Do not emit a spurious "transition".
        // (AVR emits when a listener fires on change; initial state is not emitted.)
      }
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

  private dropMonitorConnection(err?: Error): void {
    const s = this.monitorSocket;
    this.monitorSocket = null;
    if (!this.monitorConnecting) {
      this.monitorConnectPromise = null;
    }
    this.monitorBuf = "";
    const pending = this.monitorPending;
    this.monitorPending = null;
    if (pending) {
      clearTimeout(pending.timer);
      pending.reject(err ?? new Error("qemu monitor disconnected"));
    }
    if (s) {
      s.removeAllListeners();
      try { s.destroy(); } catch { /* ignore */ }
    }
  }

  private cleanupSocket(): void {
    this.dropMonitorConnection();
    if (this.monitorSockPath) {
      try { rmSync(this.monitorSockPath, { force: true }); } catch { /* ignore */ }
      this.monitorSockPath = null;
    }
  }
}
