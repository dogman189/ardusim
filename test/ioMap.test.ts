import { test } from "node:test";
import assert from "node:assert/strict";
import { ioMap, megaIoMap } from "../dist/ioMap.js";

// ATmega2560 (Arduino Mega) data-space register map. Every address below is
// a data-space address from avr/include/avr/iomxx0_1.h:
//   _SFR_IO8(n)  -> n + 0x20   (_SFR_IO16(n) -> n + 0x20)
//   _SFR_MEM8(n) -> n

type MegaKey = keyof typeof megaIoMap;

function assertMega(entries: Array<[MegaKey, number]>) {
  for (const [name, address] of entries) {
    assert.equal(megaIoMap[name], address, `${String(name)} should be 0x${address.toString(16)}`);
  }
}

test("megaIoMap: external interrupt registers (EICRA/EICRB/EIMSK/EIFR)", () => {
  assertMega([
    ["EICRA", 0x69],
    ["EICRB", 0x6a],
    ["EIMSK", 0x3d],
    ["EIFR", 0x3c],
  ]);
});

test("megaIoMap: TIFR0-5 and TIMSK0-5", () => {
  assertMega([
    ["TIFR0", 0x35],
    ["TIFR1", 0x36],
    ["TIFR2", 0x37],
    ["TIFR3", 0x38],
    ["TIFR4", 0x39],
    ["TIFR5", 0x3a],
    ["TIMSK0", 0x6e],
    ["TIMSK1", 0x6f],
    ["TIMSK2", 0x70],
    ["TIMSK3", 0x71],
    ["TIMSK4", 0x72],
    ["TIMSK5", 0x73],
  ]);
});

test("megaIoMap: extended ports H, J, K, L (0x100-0x10B)", () => {
  assertMega([
    ["PINH", 0x100],
    ["DDRH", 0x101],
    ["PORTH", 0x102],
    ["PINJ", 0x103],
    ["DDRJ", 0x104],
    ["PORTJ", 0x105],
    ["PINK", 0x106],
    ["DDRK", 0x107],
    ["PORTK", 0x108],
    ["PINL", 0x109],
    ["DDRL", 0x10a],
    ["PORTL", 0x10b],
  ]);
});

test("megaIoMap: USART1 register block (0xC8-0xCE)", () => {
  assertMega([
    ["UCSR1A", 0xc8],
    ["UCSR1B", 0xc9],
    ["UCSR1C", 0xca],
    ["UBRR1L", 0xcc],
    ["UBRR1H", 0xcd],
    ["UDR1", 0xce],
  ]);
});

test("megaIoMap: USART2 register block (0xD0-0xD6)", () => {
  assertMega([
    ["UCSR2A", 0xd0],
    ["UCSR2B", 0xd1],
    ["UCSR2C", 0xd2],
    ["UBRR2L", 0xd4],
    ["UBRR2H", 0xd5],
    ["UDR2", 0xd6],
  ]);
});

test("megaIoMap: USART3 register block (0x130-0x136)", () => {
  assertMega([
    ["UCSR3A", 0x130],
    ["UCSR3B", 0x131],
    ["UCSR3C", 0x132],
    ["UBRR3L", 0x134],
    ["UBRR3H", 0x135],
    ["UDR3", 0x136],
  ]);
});

test("megaIoMap: Timer3 register block (0x90-0x9D)", () => {
  assertMega([
    ["TCCR3A", 0x90],
    ["TCCR3B", 0x91],
    ["TCCR3C", 0x92],
    ["TCNT3L", 0x94],
    ["TCNT3H", 0x95],
    ["ICR3L", 0x96],
    ["ICR3H", 0x97],
    ["OCR3AL", 0x98],
    ["OCR3AH", 0x99],
    ["OCR3BL", 0x9a],
    ["OCR3BH", 0x9b],
    ["OCR3CL", 0x9c],
    ["OCR3CH", 0x9d],
  ]);
});

test("megaIoMap: Timer4 register block (0xA0-0xAD)", () => {
  assertMega([
    ["TCCR4A", 0xa0],
    ["TCCR4B", 0xa1],
    ["TCCR4C", 0xa2],
    ["TCNT4L", 0xa4],
    ["TCNT4H", 0xa5],
    ["ICR4L", 0xa6],
    ["ICR4H", 0xa7],
    ["OCR4AL", 0xa8],
    ["OCR4AH", 0xa9],
    ["OCR4BL", 0xaa],
    ["OCR4BH", 0xab],
    ["OCR4CL", 0xac],
    ["OCR4CH", 0xad],
  ]);
});

test("megaIoMap: Timer5 register block (0x120-0x12D)", () => {
  assertMega([
    ["TCCR5A", 0x120],
    ["TCCR5B", 0x121],
    ["TCCR5C", 0x122],
    ["TCNT5L", 0x124],
    ["TCNT5H", 0x125],
    ["ICR5L", 0x126],
    ["ICR5H", 0x127],
    ["OCR5AL", 0x128],
    ["OCR5AH", 0x129],
    ["OCR5BL", 0x12a],
    ["OCR5BH", 0x12b],
    ["OCR5CL", 0x12c],
    ["OCR5CH", 0x12d],
  ]);
});

test("ioMap: 328P map is untouched by the Mega map", () => {
  assert.equal(ioMap.EICRA, 0x69);
  assert.equal(ioMap.EIMSK, 0x3d);
  assert.equal(ioMap.EIFR, 0x3c);
  assert.equal(ioMap.TCCR1A, 0x80);
  assert.equal(ioMap.UCSR0A, 0xc0);
  assert.ok(!("EICRB" in ioMap), "328P map has no EICRB");
  assert.ok(!("TIFR3" in ioMap), "328P map has no TIFR3");
  assert.ok(!("TIMSK5" in ioMap), "328P map has no TIMSK5");
  assert.ok(!("PORTH" in ioMap), "328P map has no PORTH");
});
