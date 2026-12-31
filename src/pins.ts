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
export type PortId = "B" | "C" | "D";

export interface UnoPin {
  /** Digital port the pin belongs to (absent for A6/A7). */
  port?: PortId;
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

/** Arduino LED_BUILTIN is digital pin 13 (PB5). */
export const LED_BUILTIN = 13;