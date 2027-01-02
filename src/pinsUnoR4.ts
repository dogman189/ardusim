/**
 * Arduino Uno R4 Minima (Renesas RA4M1) digital pin map.
 *
 * Index = Arduino pin number (D0-D19). D14-D19 correspond to A0-A5.
 * Source of truth: ArduinoCore-renesas variants/MINIMA/variant.cpp
 * (real board mapping, NOT the QEMU fork hello.c labels).
 *
 * RA4M1 GPIO register layout (used by Task 5 GPIO polling):
 *   PORTm base = 0x4004_0000 + 0x20 * m   (m = 0-5)
 *   PCNTR1 @ +0x00 : [31:16] PODR (output data), [15:0] PDR (direction)
 *   PCNTR2 @ +0x04 : [31:16] EIDR,              [15:0] PIDR (input data)
 * So for bit n: PODR mask = 1 << (16 + n), PDR mask = 1 << n,
 *               PIDR mask = 1 << n.
 */

/** A single Uno R4 Minima pin's RA4M1 GPIO location. */
export interface UnoR4Pin {
  /** RA4M1 port index (P0..P5). */
  port: number;
  /** Bit within the port (0-15). */
  bit: number;
}

export const unoR4PinMap: readonly UnoR4Pin[] = [
  { port: 3, bit: 1 },  // D0  = P301 (RX)
  { port: 3, bit: 2 },  // D1  = P302 (TX)
  { port: 1, bit: 5 },  // D2  = P105
  { port: 1, bit: 4 },  // D3  = P104
  { port: 1, bit: 3 },  // D4  = P103
  { port: 1, bit: 2 },  // D5  = P102
  { port: 1, bit: 6 },  // D6  = P106
  { port: 1, bit: 7 },  // D7  = P107
  { port: 3, bit: 4 },  // D8  = P304
  { port: 3, bit: 3 },  // D9  = P303
  { port: 1, bit: 12 }, // D10 = P112
  { port: 1, bit: 9 },  // D11 = P109
  { port: 1, bit: 10 }, // D12 = P110
  { port: 1, bit: 11 }, // D13 = P111 (LED_BUILTIN)
  { port: 0, bit: 14 }, // D14 = A0 = P014
  { port: 0, bit: 0 },  // D15 = A1 = P000
  { port: 0, bit: 1 },  // D16 = A2 = P001
  { port: 0, bit: 2 },  // D17 = A3 = P002
  { port: 1, bit: 1 },  // D18 = A4 = P101
  { port: 1, bit: 0 },  // D19 = A5 = P100
];

/** Arduino LED_BUILTIN on Uno R4 Minima is digital pin 13 (P111). */
export const UNO_R4_LED_BUILTIN = 13;

/** RA4M1 GPIO port register base address. */
export const RA_PORT_BASE = 0x4004_0000;
/** Byte stride between successive RA4M1 PORTm register blocks. */
export const RA_PORT_STRIDE = 0x20;
/** PCNTR1 offset: [31:16] PODR (output), [15:0] PDR (direction). */
export const RA_PCNTR1_OFFSET = 0x00;
/** PCNTR2 offset: [31:16] EIDR, [15:0] PIDR (input). */
export const RA_PCNTR2_OFFSET = 0x04;

/** Base address of RA4M1 PORTm registers (m = 0-5). */
export function raPortBase(port: number): number {
  return RA_PORT_BASE + RA_PORT_STRIDE * port;
}

/** Bit index of pin n inside the PODR (upper 16 bits of PCNTR1). */
export function raPodrBit(bit: number): number {
  return 16 + bit;
}

/** Bit index of pin n inside PDR/PIDR (lower 16 bits of PCNTR1/PCNTR2). */
export function raPdrBit(bit: number): number {
  return bit;
}
