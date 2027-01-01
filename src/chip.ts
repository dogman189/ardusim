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
import { unoPinMap, type PortId, type UnoPin } from "./pins.js";

const CLOCK_HZ = 16_000_000;
const CYCLES_PER_MS = CLOCK_HZ / 1000; // 16 000 cycles per simulated millisecond
const FLASH_WORDS = 0x4000; // 32 KB flash = 16384 words
export const FLASH_BYTES = FLASH_WORDS * 2; // 328P flash, in bytes
export const SRAM_BYTES = 2048; // 328P SRAM; RAMEND = 0x8FF
export const EEPROM_BYTES = 1024; // 328P EEPROM

export interface Chip {
  loadHex(hex: string): void;
  runForSimulatedMs(ms: number): void; // ms = Infinity for unbounded
  setPin(pin: number, level: 0 | 1): void; // drive a digital input
  getPin(pin: number): 0 | 1;
  peek(addr: number): number; // data-space address
  onSerialData(cb: (text: string) => void): void;
  writeSerialInput(data: Uint8Array): void; // host->chip serial bytes
  onPinChange(cb: (pin: number, level: 0 | 1, simTimeMs: number) => void): void;
  getSimulatedMs(): number;
  reset(): void;
}

class ChipImpl implements Chip {
  private readonly cpu: CPU;
  private readonly ports: Record<PortId, AVRIOPort>;
  private readonly timers: AVRTimer[];
  private readonly usart: AVRUSART;
  // Kept for later tasks (e.g. driving adc.channelValues for analogRead):
  private readonly adc: AVRADC;
  private readonly eeprom: AVREEPROM;
  private readonly watchdog: AVRWatchdog;

  private serialDataCb: ((text: string) => void) | null = null;
  // Host->chip serial input FIFO: bytes queue here until the sketch enables
  // RX, then arrive one at a time paced at its baud rate (the emulated UART
  // buffers no deeper). Unbounded in v1 — see the serial-input design doc.
  private pendingInput: Uint8Array | null = null;
  private pendingOffset = 0;
  private pinChangeCb: ((pin: number, level: 0 | 1, simTimeMs: number) => void) | null = null;

  /** Reverse map: "D3" -> 2, "C0" -> 14, ... (port bit -> Uno pin number). */
  private readonly unoPinByPortBit: Map<string, number> = new Map();

  constructor(options?: ChipOptions) {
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

    this.usart = new AVRUSART(this.cpu, usart0Config, CLOCK_HZ);
    this.usart.onByteTransmit = (byte) => {
      this.serialDataCb?.(String.fromCharCode(byte));
    };

    this.adc = new AVRADC(this.cpu, adcConfig);
    new AVRSPI(this.cpu, spiConfig, CLOCK_HZ);
    new AVRTWI(this.cpu, twiConfig, CLOCK_HZ);
    // The core's EEPROM library polls EEPE; without this peripheral every
    // EEPROM.read()/write() in a sketch would hang forever.
    this.eeprom = new AVREEPROM(
      this.cpu,
      options?.eepromBackend ?? new EEPROMMemoryBackend(EEPROM_BYTES),
      eepromConfig
    );

    // The watchdog needs a clock source (its 128 kHz RC oscillator).
    const clock = new AVRClock(this.cpu, CLOCK_HZ);
    this.watchdog = new AVRWatchdog(this.cpu, watchdogConfig, clock);
  }

  loadHex(hex: string): void {
    // Minimal Intel HEX loader: type-00 data records only. The 328P's flash
    // is under 64 KB, so avr-objcopy never emits extended-address records.
    const flash = new Uint8Array(this.cpu.progMem.buffer);
    flash.fill(0);
    for (const line of hex.split("\n")) {
      if (line.startsWith(":") && line.slice(7, 9) === "00") {
        const len = parseInt(line.slice(1, 3), 16);
        const addr = parseInt(line.slice(3, 7), 16);
        for (let i = 0; i < len; i++) {
          flash[addr + i] = parseInt(line.slice(9 + i * 2, 11 + i * 2), 16);
        }
      }
    }
  }

  runForSimulatedMs(ms: number): void {
    const targetCycles = this.cpu.cycles + ms * CYCLES_PER_MS;
    while (this.cpu.cycles < targetCycles) {
      avrInstruction(this.cpu);
      // tick() delivers at most one clock event and one interrupt per call
      // (and only while the SREG I-bit is set), matching the CPU's model.
      this.cpu.tick();
      this.pumpSerialInput(); // no-op while the input FIFO is empty
    }
  }

  getSimulatedMs(): number {
    return this.cpu.cycles / CYCLES_PER_MS;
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
    if (data.length === 0) return;
    // Copy into the chip's own buffer: stdin chunks are libuv-owned and may
    // be reused once this call returns.
    if (this.pendingInput === null || this.pendingOffset === this.pendingInput.length) {
      this.pendingInput = new Uint8Array(data.length);
      this.pendingInput.set(data);
      this.pendingOffset = 0;
    } else {
      // Compact the unconsumed tail, then append.
      const tail = this.pendingInput.subarray(this.pendingOffset);
      const merged = new Uint8Array(tail.length + data.length);
      merged.set(tail);
      merged.set(data, tail.length);
      this.pendingInput = merged;
      this.pendingOffset = 0;
    }
  }

  /**
   * Feed one queued byte into the emulated USART — but only when it can take
   * one. avr8js sets rxBusy from the moment a byte is accepted until it has
   * been shifted in at the current baud rate, so gating on rxEnable && !rxBusy
   * paces delivery at the sketch's baud rate and lets input written before
   * Serial.begin() survive until the sketch listens. The empty-FIFO path is
   * one branch: no allocation, nothing touched.
   */
  private pumpSerialInput(): void {
    if (this.pendingInput === null || this.pendingOffset >= this.pendingInput.length) {
      return;
    }
    if (!this.usart.rxEnable || this.usart.rxBusy) {
      return;
    }
    this.usart.writeByte(this.pendingInput[this.pendingOffset++]);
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
  eepromBackend?: EEPROMBackend; // injected EEPROM storage (e.g. file-backed)
}

export function createChip(options?: ChipOptions): Chip {
  return new ChipImpl(options);
}