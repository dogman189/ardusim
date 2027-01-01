/**
 * Arduino Uno pin map.
 *
 * Index = Arduino pin number as used by sketches and the CLI:
 *   0-7    D0-D7   = PD0-PD7
 *   8-13   D8-D13  = PB0-PB5   (13 = LED_BUILTIN)
 *   14-19  A0-A5   = PC0-PC5   (also ADC0-ADC5)
 *   20-21  A6-A7   = ADC6/ADC7 (chip pins PC6/PC7; not bonded to the UNO
 *                              header, so they have no digital port here)
 *
 * Port/bit assignments follow vendor/arduino-core/variants/standard/
 * pins_arduino.h (ArduinoCore-avr 1.8.8); ADC channels follow the 328P
 * datasheet — only port C pins are ADC inputs.
 */
/** ATmega2560 ports A-L (no port I); the Uno uses the B/C/D subset. */
export type PortId =
  | "A"
  | "B"
  | "C"
  | "D"
  | "E"
  | "F"
  | "G"
  | "H"
  | "J"
  | "K"
  | "L";

/** Ports present on the Uno (ATmega328P). */
export type UnoPortId = "B" | "C" | "D";

export interface UnoPin {
  /** Digital port the pin belongs to (absent for A6/A7). */
  port?: UnoPortId;
  /** Bit within the port (0-7). */
  bit?: number;
  /** ADC channel (0-7); present only on pins that are ADC inputs (A0-A7). */
  adcChannel?: number;
}

export const unoPinMap: readonly UnoPin[] = [
  { port: "D", bit: 0 }, // D0  (RX)
  { port: "D", bit: 1 }, // D1  (TX)
  { port: "D", bit: 2 }, // D2  (INT0)
  { port: "D", bit: 3 }, // D3  (INT1)
  { port: "D", bit: 4 }, // D4
  { port: "D", bit: 5 }, // D5  (OC0A — PWM)
  { port: "D", bit: 6 }, // D6  (OC0B — PWM)
  { port: "D", bit: 7 }, // D7
  { port: "B", bit: 0 }, // D8
  { port: "B", bit: 1 }, // D9  (OC1A — PWM)
  { port: "B", bit: 2 }, // D10 (SS  / OC1B — PWM)
  { port: "B", bit: 3 }, // D11 (MOSI)
  { port: "B", bit: 4 }, // D12 (MISO)
  { port: "B", bit: 5 }, // D13 (SCK, LED_BUILTIN)
  { port: "C", bit: 0, adcChannel: 0 }, // A0
  { port: "C", bit: 1, adcChannel: 1 }, // A1
  { port: "C", bit: 2, adcChannel: 2 }, // A2
  { port: "C", bit: 3, adcChannel: 3 }, // A3
  { port: "C", bit: 4, adcChannel: 4 }, // A4 (SDA)
  { port: "C", bit: 5, adcChannel: 5 }, // A5 (SCL)
  { adcChannel: 6 }, // A6  (ADC6 — not on the UNO header)
  { adcChannel: 7 }, // A7  (ADC7 — not on the UNO header)
];

/**
 * Arduino Mega 2560 pin map.
 *
 * Index = Arduino digital pin number (0-69); every pin has a port and bit.
 * Assignments follow vendor/arduino-core/variants/mega/pins_arduino.h.
 * Analog pins A0-A7 are D54-D61 (PF0-PF7) and A8-A15 are D62-D69 (PK0-PK7).
 */
export interface MegaPin {
  /** Digital port the pin belongs to (A-L; no I on the 2560). */
  port: PortId;
  /** Bit within the port (0-7). */
  bit: number;
}

export const megaPinMap: readonly MegaPin[] = [
  { port: "E", bit: 0 }, // D0
  { port: "E", bit: 1 }, // D1
  { port: "E", bit: 4 }, // D2
  { port: "E", bit: 5 }, // D3
  { port: "G", bit: 5 }, // D4
  { port: "E", bit: 3 }, // D5
  { port: "H", bit: 3 }, // D6
  { port: "H", bit: 4 }, // D7
  { port: "H", bit: 5 }, // D8
  { port: "H", bit: 6 }, // D9
  { port: "B", bit: 4 }, // D10
  { port: "B", bit: 5 }, // D11
  { port: "B", bit: 6 }, // D12
  { port: "B", bit: 7 }, // D13 (LED_BUILTIN)
  { port: "J", bit: 1 }, // D14
  { port: "J", bit: 0 }, // D15
  { port: "H", bit: 1 }, // D16
  { port: "H", bit: 0 }, // D17
  { port: "D", bit: 3 }, // D18
  { port: "D", bit: 2 }, // D19
  { port: "D", bit: 1 }, // D20
  { port: "D", bit: 0 }, // D21
  { port: "A", bit: 0 }, // D22
  { port: "A", bit: 1 }, // D23
  { port: "A", bit: 2 }, // D24
  { port: "A", bit: 3 }, // D25
  { port: "A", bit: 4 }, // D26
  { port: "A", bit: 5 }, // D27
  { port: "A", bit: 6 }, // D28
  { port: "A", bit: 7 }, // D29
  { port: "C", bit: 7 }, // D30
  { port: "C", bit: 6 }, // D31
  { port: "C", bit: 5 }, // D32
  { port: "C", bit: 4 }, // D33
  { port: "C", bit: 3 }, // D34
  { port: "C", bit: 2 }, // D35
  { port: "C", bit: 1 }, // D36
  { port: "C", bit: 0 }, // D37
  { port: "D", bit: 7 }, // D38
  { port: "G", bit: 2 }, // D39
  { port: "G", bit: 1 }, // D40
  { port: "G", bit: 0 }, // D41
  { port: "L", bit: 7 }, // D42
  { port: "L", bit: 6 }, // D43
  { port: "L", bit: 5 }, // D44
  { port: "L", bit: 4 }, // D45
  { port: "L", bit: 3 }, // D46
  { port: "L", bit: 2 }, // D47
  { port: "L", bit: 1 }, // D48
  { port: "L", bit: 0 }, // D49
  { port: "B", bit: 3 }, // D50
  { port: "B", bit: 2 }, // D51
  { port: "B", bit: 1 }, // D52
  { port: "B", bit: 0 }, // D53
  { port: "F", bit: 0 }, // D54 (A0)
  { port: "F", bit: 1 }, // D55 (A1)
  { port: "F", bit: 2 }, // D56 (A2)
  { port: "F", bit: 3 }, // D57 (A3)
  { port: "F", bit: 4 }, // D58 (A4)
  { port: "F", bit: 5 }, // D59 (A5)
  { port: "F", bit: 6 }, // D60 (A6)
  { port: "F", bit: 7 }, // D61 (A7)
  { port: "K", bit: 0 }, // D62 (A8)
  { port: "K", bit: 1 }, // D63 (A9)
  { port: "K", bit: 2 }, // D64 (A10)
  { port: "K", bit: 3 }, // D65 (A11)
  { port: "K", bit: 4 }, // D66 (A12)
  { port: "K", bit: 5 }, // D67 (A13)
  { port: "K", bit: 6 }, // D68 (A14)
  { port: "K", bit: 7 }, // D69 (A15)
];

/** Arduino LED_BUILTIN is digital pin 13 (PB5 on Uno, PB7 on Mega). */
export const LED_BUILTIN = 13;