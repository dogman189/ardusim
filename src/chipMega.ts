/**
 * ATmega2560 (Arduino Mega 2560) chip assembly on avr8js.
 *
 * Same engine building blocks as the Uno 328P assembly (src/chip.ts), hand-wired
 * for the 2560: 256 KB flash with 22-bit PC frames, ports A-L, timers 0-5,
 * USART0-3, 16-channel ADC, SPI, TWI, 4 KB EEPROM and watchdog.
 *
 * Every Mega config is a spread-clone of the bundled avr8js config or hand-built
 * fresh — the bundled objects are never mutated. Register addresses and
 * interrupt vectors come from the verified design tables; interrupt `address`
 * is the flash word index (2 * vector number).
 */

import {
  avrInstruction,
  AVRADC,
  ADCMuxInputType,
  type ADCConfig,
  type ADCMuxConfiguration,
  AVRClock,
  AVREEPROM,
  EEPROMMemoryBackend,
  AVRIOPort,
  type AVRExternalInterrupt,
  type AVRPortConfig,
  INT0,
  INT1,
  PCINT0,
  PCINT2,
  portAConfig,
  portBConfig,
  portCConfig,
  portDConfig,
  portEConfig,
  portFConfig,
  portGConfig,
  portHConfig,
  portJConfig,
  portKConfig,
  portLConfig,
  AVRSPI,
  AVRTWI,
  AVRUSART,
  AVRTimer,
  type AVRTimerConfig,
  AVRWatchdog,
  CPU,
  adcConfig,
  eepromConfig,
  spiConfig,
  twiConfig,
  usart0Config,
  watchdogConfig,
} from "avr8js";
import type { Chip, ChipOptions } from "./chip.js";
import { decodeHex } from "./hex.js";
import { megaPinMap, type MegaPin, type PortId } from "./pins.js";
import { SerialPump } from "./serialPump.js";

const DEFAULT_CLOCK_HZ = 16_000_000;
const FLASH_WORDS = 0x20000; // 256 KB flash = 131072 words
const SRAM_WINDOW = 0x2100; // data window 0x2200 bytes; reset SP = 0x21FF
const MEGA_EEPROM_BYTES = 4096;

// ---- External interrupts (hand-built except bundled INT0/INT1) ----

const INT2: AVRExternalInterrupt = {
  EICR: 0x69,
  EIMSK: 0x3d,
  EIFR: 0x3c,
  index: 2,
  iscOffset: 4,
  interrupt: 0x06,
};

const INT3: AVRExternalInterrupt = {
  EICR: 0x69,
  EIMSK: 0x3d,
  EIFR: 0x3c,
  index: 3,
  iscOffset: 6,
  interrupt: 0x08,
};

const INT4: AVRExternalInterrupt = {
  EICR: 0x6a,
  EIMSK: 0x3d,
  EIFR: 0x3c,
  index: 4,
  iscOffset: 0,
  interrupt: 0x0a,
};

const INT5: AVRExternalInterrupt = {
  EICR: 0x6a,
  EIMSK: 0x3d,
  EIFR: 0x3c,
  index: 5,
  iscOffset: 2,
  interrupt: 0x0c,
};

const INT6: AVRExternalInterrupt = {
  EICR: 0x6a,
  EIMSK: 0x3d,
  EIFR: 0x3c,
  index: 6,
  iscOffset: 4,
  interrupt: 0x0e,
};

const INT7: AVRExternalInterrupt = {
  EICR: 0x6a,
  EIMSK: 0x3d,
  EIFR: 0x3c,
  index: 7,
  iscOffset: 6,
  interrupt: 0x10,
};

// ---- Ports (spread-clones of bundled portAConfig…portLConfig) ----

/**
 * Clone a bundled port config with the 328P interrupt wiring removed.
 * `pinChange` is omitted (undefined), which AVRIOPort treats like null.
 */
function plainPort(base: AVRPortConfig): AVRPortConfig {
  const { pinChange: _pinChange, ...rest } = base;
  return { ...rest, externalInterrupts: [] };
}

const megaPortConfigs: Record<PortId, AVRPortConfig> = {
  A: plainPort(portAConfig),
  B: {
    ...portBConfig,
    externalInterrupts: [],
    pinChange: { ...PCINT0, pinChangeInterrupt: 0x12 },
  },
  C: plainPort(portCConfig),
  D: {
    ...plainPort(portDConfig),
    externalInterrupts: [INT0, INT1, INT2, INT3, null, null, null, null],
  },
  E: {
    ...plainPort(portEConfig),
    externalInterrupts: [null, null, null, null, INT4, INT5, INT6, INT7],
  },
  F: plainPort(portFConfig),
  G: plainPort(portGConfig),
  H: plainPort(portHConfig),
  J: plainPort(portJConfig),
  K: {
    ...portKConfig,
    externalInterrupts: [],
    pinChange: { ...PCINT2, pinChangeInterrupt: 0x16 },
  },
  L: plainPort(portLConfig),
};

// ---- Timers 0-5 (all hand-built) ----

const timer01Dividers: AVRTimerConfig["dividers"] = {
  0: 0,
  1: 1,
  2: 8,
  3: 64,
  4: 256,
  5: 1024,
  6: 0,
  7: 0,
};

const timer2Dividers: AVRTimerConfig["dividers"] = {
  0: 0,
  1: 1,
  2: 8,
  3: 32,
  4: 64,
  5: 128,
  6: 256,
  7: 1024,
};

const timerBits8 = {
  TOV: 1,
  OCFA: 2,
  OCFB: 4,
  OCFC: 0,
  TOIE: 1,
  OCIEA: 2,
  OCIEB: 4,
  OCIEC: 0,
};

const timerBits16 = {
  TOV: 1,
  OCFA: 2,
  OCFB: 4,
  OCFC: 8,
  TOIE: 1,
  OCIEA: 2,
  OCIEB: 4,
  OCIEC: 8,
};

// Timers 1/3/4/5 model COMPC (OCFC/OCIEC = 0x08) for register fidelity.
// Timer1's COMPC is left unwired (the variant's PWM table has no TIMER1C);
// timers 3-5 route A/B/C per the variant pin map.
const megaTimer0Config: AVRTimerConfig = {
  bits: 8,
  dividers: timer01Dividers,
  captureInterrupt: 0,
  compAInterrupt: 0x2a,
  compBInterrupt: 0x2c,
  compCInterrupt: 0,
  ovfInterrupt: 0x2e,
  TIFR: 0x35,
  OCRA: 0x47,
  OCRB: 0x48,
  OCRC: 0,
  ICR: 0,
  TCNT: 0x46,
  TCCRA: 0x44,
  TCCRB: 0x45,
  TCCRC: 0,
  TIMSK: 0x6e,
  ...timerBits8,
  compPortA: megaPortConfigs.B.PORT,
  compPinA: 7,
  compPortB: megaPortConfigs.G.PORT,
  compPinB: 5,
  compPortC: 0,
  compPinC: 0,
  externalClockPort: 0,
  externalClockPin: 0,
};

const megaTimer1Config: AVRTimerConfig = {
  bits: 16,
  dividers: timer01Dividers,
  captureInterrupt: 0x20,
  compAInterrupt: 0x22,
  compBInterrupt: 0x24,
  compCInterrupt: 0x26,
  ovfInterrupt: 0x28,
  TIFR: 0x36,
  OCRA: 0x88,
  OCRB: 0x8a,
  OCRC: 0x8c,
  ICR: 0x86,
  TCNT: 0x84,
  TCCRA: 0x80,
  TCCRB: 0x81,
  TCCRC: 0x82,
  TIMSK: 0x6f,
  ...timerBits16,
  compPortA: megaPortConfigs.B.PORT,
  compPinA: 5,
  compPortB: megaPortConfigs.B.PORT,
  compPinB: 6,
  compPortC: 0,
  compPinC: 0,
  externalClockPort: 0,
  externalClockPin: 0,
};

const megaTimer2Config: AVRTimerConfig = {
  bits: 8,
  dividers: timer2Dividers,
  captureInterrupt: 0,
  compAInterrupt: 0x1a,
  compBInterrupt: 0x1c,
  compCInterrupt: 0,
  ovfInterrupt: 0x1e,
  TIFR: 0x37,
  OCRA: 0xb3,
  OCRB: 0xb4,
  OCRC: 0,
  ICR: 0,
  TCNT: 0xb2,
  TCCRA: 0xb0,
  TCCRB: 0xb1,
  TCCRC: 0,
  TIMSK: 0x70,
  ...timerBits8,
  compPortA: megaPortConfigs.B.PORT,
  compPinA: 4,
  compPortB: megaPortConfigs.H.PORT,
  compPinB: 6,
  compPortC: 0,
  compPinC: 0,
  externalClockPort: 0,
  externalClockPin: 0,
};

const megaTimer3Config: AVRTimerConfig = {
  bits: 16,
  dividers: timer01Dividers,
  captureInterrupt: 0x3e,
  compAInterrupt: 0x40,
  compBInterrupt: 0x42,
  compCInterrupt: 0x44,
  ovfInterrupt: 0x46,
  TIFR: 0x38,
  OCRA: 0x98,
  OCRB: 0x9a,
  OCRC: 0x9c,
  ICR: 0x96,
  TCNT: 0x94,
  TCCRA: 0x90,
  TCCRB: 0x91,
  TCCRC: 0x92,
  TIMSK: 0x71,
  ...timerBits16,
  compPortA: megaPortConfigs.E.PORT,
  compPinA: 3,
  compPortB: megaPortConfigs.E.PORT,
  compPinB: 4,
  compPortC: megaPortConfigs.E.PORT,
  compPinC: 5,
  externalClockPort: 0,
  externalClockPin: 0,
};

const megaTimer4Config: AVRTimerConfig = {
  bits: 16,
  dividers: timer01Dividers,
  captureInterrupt: 0x52,
  compAInterrupt: 0x54,
  compBInterrupt: 0x56,
  compCInterrupt: 0x58,
  ovfInterrupt: 0x5a,
  TIFR: 0x39,
  OCRA: 0xa8,
  OCRB: 0xaa,
  OCRC: 0xac,
  ICR: 0xa6,
  TCNT: 0xa4,
  TCCRA: 0xa0,
  TCCRB: 0xa1,
  TCCRC: 0xa2,
  TIMSK: 0x72,
  ...timerBits16,
  compPortA: megaPortConfigs.H.PORT,
  compPinA: 3,
  compPortB: megaPortConfigs.H.PORT,
  compPinB: 4,
  compPortC: megaPortConfigs.H.PORT,
  compPinC: 5,
  externalClockPort: 0,
  externalClockPin: 0,
};

const megaTimer5Config: AVRTimerConfig = {
  bits: 16,
  dividers: timer01Dividers,
  captureInterrupt: 0x5c,
  compAInterrupt: 0x5e,
  compBInterrupt: 0x60,
  compCInterrupt: 0x62,
  ovfInterrupt: 0x64,
  TIFR: 0x3a,
  OCRA: 0x128,
  OCRB: 0x12a,
  OCRC: 0x12c,
  ICR: 0x126,
  TCNT: 0x124,
  TCCRA: 0x120,
  TCCRB: 0x121,
  TCCRC: 0x122,
  TIMSK: 0x73,
  ...timerBits16,
  compPortA: megaPortConfigs.L.PORT,
  compPinA: 3,
  compPortB: megaPortConfigs.L.PORT,
  compPinB: 4,
  compPortC: megaPortConfigs.L.PORT,
  compPinC: 5,
  externalClockPort: 0,
  externalClockPin: 0,
};

// ---- USARTs (spread-clones of usart0Config with 2560 register blocks/vectors) ----

const megaUsart0Config = {
  ...usart0Config,
  rxCompleteInterrupt: 0x32,
  dataRegisterEmptyInterrupt: 0x34,
  txCompleteInterrupt: 0x36,
};

const megaUsart1Config = {
  ...usart0Config,
  rxCompleteInterrupt: 0x48,
  dataRegisterEmptyInterrupt: 0x4a,
  txCompleteInterrupt: 0x4c,
  UCSRA: 0xc8,
  UCSRB: 0xc9,
  UCSRC: 0xca,
  UBRRL: 0xcc,
  UBRRH: 0xcd,
  UDR: 0xce,
};

const megaUsart2Config = {
  ...usart0Config,
  rxCompleteInterrupt: 0x66,
  dataRegisterEmptyInterrupt: 0x68,
  txCompleteInterrupt: 0x6a,
  UCSRA: 0xd0,
  UCSRB: 0xd1,
  UCSRC: 0xd2,
  UBRRL: 0xd4,
  UBRRH: 0xd5,
  UDR: 0xd6,
};

const megaUsart3Config = {
  ...usart0Config,
  rxCompleteInterrupt: 0x6c,
  dataRegisterEmptyInterrupt: 0x6e,
  txCompleteInterrupt: 0x70,
  UCSRA: 0x130,
  UCSRB: 0x131,
  UCSRC: 0x132,
  UBRRL: 0x134,
  UBRRH: 0x135,
  UDR: 0x136,
};

// ---- ADC (16 channels, MUX5 keys 32-39 -> channels 8-15) ----

const megaMuxChannels: ADCMuxConfiguration = {};
for (let channel = 0; channel < 8; channel++) {
  megaMuxChannels[channel] = {
    type: ADCMuxInputType.SingleEnded,
    channel,
  };
  megaMuxChannels[channel + 32] = {
    type: ADCMuxInputType.SingleEnded,
    channel: channel + 8,
  };
}

export const megaAdcConfig: ADCConfig = {
  ...adcConfig,
  adcInterrupt: 0x3a,
  numChannels: 16,
  muxInputMask: 0x3f,
  muxChannels: megaMuxChannels,
  adcReferences: [...adcConfig.adcReferences],
};

// ---- SPI / TWI / watchdog / EEPROM clones ----

const megaSpiConfig = { ...spiConfig, spiInterrupt: 0x30 };
const megaTwiConfig = { ...twiConfig, twiInterrupt: 0x4e };
const megaWatchdogConfig = { ...watchdogConfig, watchdogInterrupt: 0x18 };
const megaEepromConfig = { ...eepromConfig, eepromReadyInterrupt: 0x3c };

export class MegaChipImpl implements Chip {
  private readonly cpu: CPU;
  private readonly ports: Record<PortId, AVRIOPort>;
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

  /** Reverse map: "B7" -> 13, ... (port bit -> Mega pin number). */
  private readonly megaPinByPortBit: Map<string, number> = new Map();

  constructor(options?: ChipOptions) {
    this.clockHz = options?.clockHz ?? DEFAULT_CLOCK_HZ;
    this.cyclesPerMs = this.clockHz / 1000;
    this.cpu = new CPU(new Uint16Array(FLASH_WORDS), SRAM_WINDOW);

    // Ports first: the timer configs reference port registers for their
    // output-compare pins (resolved lazily via cpu.gpioByPort, but building
    // ports first keeps that table populated from the start).
    this.ports = {
      A: new AVRIOPort(this.cpu, megaPortConfigs.A),
      B: new AVRIOPort(this.cpu, megaPortConfigs.B),
      C: new AVRIOPort(this.cpu, megaPortConfigs.C),
      D: new AVRIOPort(this.cpu, megaPortConfigs.D),
      E: new AVRIOPort(this.cpu, megaPortConfigs.E),
      F: new AVRIOPort(this.cpu, megaPortConfigs.F),
      G: new AVRIOPort(this.cpu, megaPortConfigs.G),
      H: new AVRIOPort(this.cpu, megaPortConfigs.H),
      J: new AVRIOPort(this.cpu, megaPortConfigs.J),
      K: new AVRIOPort(this.cpu, megaPortConfigs.K),
      L: new AVRIOPort(this.cpu, megaPortConfigs.L),
    };

    for (let pin = 0; pin < megaPinMap.length; pin++) {
      const entry = megaPinMap[pin];
      this.megaPinByPortBit.set(`${entry.port}${entry.bit}`, pin);
    }

    // Pin tracing: avr8js fires externalClockListeners[bit] exactly when the
    // pin-visible level changes (driven output, external setPin() or timer OC
    // override). Unbonded port bits have no Mega pin number, so no listener.
    const portIds: readonly PortId[] = [
      "A",
      "B",
      "C",
      "D",
      "E",
      "F",
      "G",
      "H",
      "J",
      "K",
      "L",
    ];
    for (const name of portIds) {
      const port = this.ports[name];
      for (let bit = 0; bit < 8; bit++) {
        const megaPin = this.megaPinByPortBit.get(`${name}${bit}`);
        if (megaPin !== undefined) {
          port.externalClockListeners[bit] = (level) => {
            this.pinChangeCb?.(megaPin, level ? 1 : 0, this.getSimulatedMs());
          };
        }
      }
    }

    // Mega timers have no external-clock wiring (externalClockPort/Pin 0), so
    // the timer never overwrites the pin-tracing listeners installed above.
    this.timers = [
      new AVRTimer(this.cpu, megaTimer0Config),
      new AVRTimer(this.cpu, megaTimer1Config),
      new AVRTimer(this.cpu, megaTimer2Config),
      new AVRTimer(this.cpu, megaTimer3Config),
      new AVRTimer(this.cpu, megaTimer4Config),
      new AVRTimer(this.cpu, megaTimer5Config),
    ];

    this.usart = new AVRUSART(this.cpu, megaUsart0Config, this.clockHz);
    this.usart.onByteTransmit = (byte) => {
      this.serialDataCb?.(String.fromCharCode(byte));
    };
    // USART1-3 are instantiated for register/interrupt fidelity only: host
    // serial is USART0-only in v1, so their TX bytes go nowhere and no host
    // input is pumped into their RX paths.
    new AVRUSART(this.cpu, megaUsart1Config, this.clockHz);
    new AVRUSART(this.cpu, megaUsart2Config, this.clockHz);
    new AVRUSART(this.cpu, megaUsart3Config, this.clockHz);

    this.adc = new AVRADC(this.cpu, megaAdcConfig);
    new AVRSPI(this.cpu, megaSpiConfig, this.clockHz);
    new AVRTWI(this.cpu, megaTwiConfig, this.clockHz);
    this.eeprom = new AVREEPROM(
      this.cpu,
      options?.eepromBackend ?? new EEPROMMemoryBackend(MEGA_EEPROM_BYTES),
      megaEepromConfig
    );

    const clock = new AVRClock(this.cpu, this.clockHz);
    this.watchdog = new AVRWatchdog(this.cpu, megaWatchdogConfig, clock);
  }

  loadHex(hex: string): void {
    // Shared decoder; writes beyond this chip's flash are silently dropped.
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
    this.ports[entry.port].setPin(entry.bit, level === 1);
  }

  getPin(pin: number): 0 | 1 {
    const entry = this.pinAt(pin);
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
    this.cpu.reset();
  }

  private pinAt(pin: number): MegaPin {
    if (!Number.isInteger(pin) || pin < 0 || pin >= megaPinMap.length) {
      throw new Error(`invalid pin ${pin} (Mega pins are 0-${megaPinMap.length - 1})`);
    }
    return megaPinMap[pin];
  }
}
