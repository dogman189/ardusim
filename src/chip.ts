/**
 * ATmega328P chip assembly on avr8js.
 *
 * avr8js ships no pre-wired 328P, so the chip is hand-assembled from the
 * engine's building blocks: CPU + ports B/C/D + timers 0/1/2 + USART0 +
 * ADC + SPI + TWI + EEPROM + clock/watchdog. Each peripheral self-wires
 * into the CPU's read/write hooks at construction time.
 *
 * Interrupt "vectors" need no separate table: avr8js interrupt configs
 * carry word addresses into the same flash image the sketch's own vector
 * table occupies. Every address below was verified against the compiled
 * blink/millis ELFs — e.g. timer0Config.ovfInterrupt = 0x20 is exactly
 * where avr-gcc puts __vector_16 (TIMER0_OVF): byte 0x40 of the vector
 * table = word 0x20. avr8js's I/O-to-data mapping (+0x20) matches the
 * data addresses the vendored core's flash tables use, so compiled sketch
 * and engine agree without translation.
 *
 * Timing is chip-cycle-only: getSimulatedMs() = cpu.cycles / 16 MHz.
 * millis()/delay() work because the vendored wiring.c's init() enables
 * TIMER0_OVF (prescaler 64 -> overflow every 256*64 = 16384 cycles =
 * 1.024 ms at 16 MHz) after sei(), and that overflow drives timer0_millis.
 */

import {
  avrInstruction,
  AVRADC,
  AVRClock,
  AVREEPROM,
  type EEPROMBackend,
  EEPROMMemoryBackend,
  AVRIOPort,
  AVRTimer,
  AVRUSART,
  AVRSPI,
  AVRTWI,
  AVRWatchdog,
  CPU,
  adcConfig,
  eepromConfig,
  portBConfig,
  portCConfig,
  portDConfig,
  spiConfig,
  timer0Config,
  timer1Config,
  timer2Config,
  twiConfig,
  usart0Config,
  watchdogConfig,
} from "avr8js";
import type { ChipName } from "./compile.js";
import { MegaChipImpl } from "./chipMega.js";
import { RenesasQemuChip } from "./chipRenesasQemu.js";
import { decodeHex } from "./hex.js";
import { unoPinMap, type UnoPin, type UnoPortId } from "./pins.js";
import { SerialPump } from "./serialPump.js";

const DEFAULT_CLOCK_HZ = 16_000_000;
const FLASH_WORDS = 0x4000; // 32 KB flash = 16384 words
export const FLASH_BYTES = FLASH_WORDS * 2; // 328P flash, in bytes
export const SRAM_BYTES = 2048; // 328P SRAM; RAMEND = 0x8FF
export const EEPROM_BYTES = 1024; // 328P EEPROM

export interface Chip {
  loadHex(hex: string): void;
  /** Load a firmware ELF (used by non-AVR targets such as uno-r4/QEMU). */
  loadElf?(elfPath: string): void | Promise<void>;
  runForSimulatedMs(ms: number): void | Promise<void>; // ms = Infinity for unbounded
  setPin(pin: number, level: 0 | 1): void; // drive a digital input
  getPin(pin: number): 0 | 1;
  peek(addr: number): number; // data-space address
  onSerialData(cb: (text: string) => void): void;
  writeSerialInput(data: Uint8Array): void; // host->chip serial bytes
  onPinChange(cb: (pin: number, level: 0 | 1, simTimeMs: number) => void): void;
  getSimulatedMs(): number;
  reset(): void;
  /** Release resources (e.g. kill a QEMU process). Optional. */
  close?(): void | Promise<void>;
}

class ChipImpl implements Chip {
  private readonly cpu: CPU;
  private readonly ports: Record<UnoPortId, AVRIOPort>;
  private readonly timers: AVRTimer[];
  private readonly usart: AVRUSART;
  // Kept for later tasks (e.g. driving adc.channelValues for analogRead):
  private readonly adc: AVRADC;
  private readonly eeprom: AVREEPROM;
  private readonly watchdog: AVRWatchdog;
  private readonly clockHz: number;
  private readonly cyclesPerMs: number;

  private serialDataCb: ((text: string) => void) | null = null;
  private readonly serialInput = new SerialPump();
  private pinChangeCb: ((pin: number, level: 0 | 1, simTimeMs: number) => void) | null = null;

  /** Reverse map: "D3" -> 2, "C0" -> 14, ... (port bit -> Uno pin number). */
  private readonly unoPinByPortBit: Map<string, number> = new Map();

  constructor(options?: ChipOptions) {
    this.clockHz = options?.clockHz ?? DEFAULT_CLOCK_HZ;
    this.cyclesPerMs = this.clockHz / 1000;
    const progMem = new Uint16Array(FLASH_WORDS);
    this.cpu = new CPU(progMem, SRAM_BYTES);

    // Ports first: the timer configs reference port registers for their
    // output-compare pins (resolved lazily via cpu.gpioByPort, but building
    // ports first keeps that table populated from the start).
    this.ports = {
      B: new AVRIOPort(this.cpu, portBConfig),
      C: new AVRIOPort(this.cpu, portCConfig),
      D: new AVRIOPort(this.cpu, portDConfig),
    };
    for (let pin = 0; pin < unoPinMap.length; pin++) {
      const entry = unoPinMap[pin];
      if (entry.port !== undefined && entry.bit !== undefined) {
        this.unoPinByPortBit.set(`${entry.port}${entry.bit}`, pin);
      }
    }

    // Pin tracing: avr8js fires externalClockListeners[bit] exactly when
    // the pin-visible level (the PIN register) changes — a driven output
    // level, an external input driven via setPin(), or a timer OC override —
    // and NOT on DDR/PORT register noise that leaves the visible level
    // unchanged. PC6/PC7 (bits 6-7 of port C) have no Uno pin number, so
    // they get no listener.
    for (const name of ["B", "C", "D"] as const) {
      const port = this.ports[name];
      for (let bit = 0; bit < 8; bit++) {
        const unoPin = this.unoPinByPortBit.get(`${name}${bit}`);
        if (unoPin !== undefined) {
          port.externalClockListeners[bit] = (level) => {
            this.pinChangeCb?.(unoPin, level ? 1 : 0, this.getSimulatedMs());
          };
        }
      }
    }

    this.timers = [
      new AVRTimer(this.cpu, timer0Config),
      new AVRTimer(this.cpu, timer1Config),
      new AVRTimer(this.cpu, timer2Config),
    ];

    this.usart = new AVRUSART(this.cpu, usart0Config, this.clockHz);
    this.usart.onByteTransmit = (byte) => {
      this.serialDataCb?.(String.fromCharCode(byte));
    };

    this.adc = new AVRADC(this.cpu, adcConfig);
    new AVRSPI(this.cpu, spiConfig, this.clockHz);
    new AVRTWI(this.cpu, twiConfig, this.clockHz);
    // The core's EEPROM library polls EEPE; without this peripheral every
    // EEPROM.read()/write() in a sketch would hang forever.
    this.eeprom = new AVREEPROM(
      this.cpu,
      options?.eepromBackend ?? new EEPROMMemoryBackend(EEPROM_BYTES),
      eepromConfig
    );

    // The watchdog needs a clock source (its 128 kHz RC oscillator).
    const clock = new AVRClock(this.cpu, this.clockHz);
    this.watchdog = new AVRWatchdog(this.cpu, watchdogConfig, clock);
  }

  loadHex(hex: string): void {
    // Shared decoder; writes beyond this chip's flash are silently dropped,
    // preserving the 328P loader's behavior for a 328P-sized progMem.
    new Uint8Array(this.cpu.progMem.buffer).fill(0);
    const decoded = decodeHex(hex);
    this.cpu.progMem.set(
      decoded.subarray(0, Math.min(decoded.length, this.cpu.progMem.length))
    );
  }

  runForSimulatedMs(ms: number): void {
    const targetCycles = this.cpu.cycles + ms * this.cyclesPerMs;
    while (this.cpu.cycles < targetCycles) {
      avrInstruction(this.cpu);
      // tick() delivers at most one clock event and one interrupt per call
      // (and only while the SREG I-bit is set), matching the CPU's model.
      this.cpu.tick();
      this.serialInput.pump(this.usart); // no-op while the input FIFO is empty
    }
  }

  getSimulatedMs(): number {
    return this.cpu.cycles / this.cyclesPerMs;
  }

  peek(addr: number): number {
    return this.cpu.readData(addr);
  }

  setPin(pin: number, level: 0 | 1): void {
    const entry = this.pinAt(pin);
    if (entry.port === undefined || entry.bit === undefined) {
      throw new Error(`pin ${pin} has no digital port (A6/A7 are ADC-only)`);
    }
    this.ports[entry.port].setPin(entry.bit, level === 1);
  }

  getPin(pin: number): 0 | 1 {
    const entry = this.pinAt(pin);
    if (entry.port === undefined || entry.bit === undefined) {
      throw new Error(`pin ${pin} has no digital port (A6/A7 are ADC-only)`);
    }
    const port = this.ports[entry.port];
    // The PIN register holds the chip-visible level: driven value for
    // outputs, externally driven value for inputs.
    return ((this.cpu.readData(port.portConfig.PIN) >> entry.bit) & 1) as 0 | 1;
  }

  onSerialData(cb: (text: string) => void): void {
    this.serialDataCb = cb;
  }

  writeSerialInput(data: Uint8Array): void {
    this.serialInput.write(data);
  }

  onPinChange(cb: (pin: number, level: 0 | 1, simTimeMs: number) => void): void {
    this.pinChangeCb = cb;
  }

  reset(): void {
    // Resets the CPU (pc -> 0, SP -> RAMEND, interrupt queue and clock
    // events cleared). SRAM contents survive — exactly like a real chip
    // reset — and the sketch's startup code re-initializes .data/.bss.
    // avr8js peripherals have no reset path, so their internal state
    // survives too; the sketch's init() reprograms every register it uses.
    this.cpu.reset();
  }

  private pinAt(pin: number): UnoPin {
    if (!Number.isInteger(pin) || pin < 0 || pin >= unoPinMap.length) {
      throw new Error(`invalid pin ${pin} (Uno pins are 0-${unoPinMap.length - 1})`);
    }
    return unoPinMap[pin];
  }
}

export interface ChipOptions {
  chip?: ChipName;
  eepromBackend?: EEPROMBackend; // injected EEPROM storage (e.g. file-backed)
  clockHz?: number; // CPU clock in Hz (default 16_000_000)
}

export function createChip(options?: ChipOptions): Chip {
  if (options?.chip === "mega2560") {
    return new MegaChipImpl(options);
  }
  if (options?.chip === "uno-r4") {
    return new RenesasQemuChip(options);
  }
  return new ChipImpl(options);
}