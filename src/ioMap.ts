/**
 * ATmega328P register map — named DATA-SPACE addresses.
 *
 * The 328P exposes its peripherals through two address spaces:
 *   - I/O space 0x00-0x3F, reached with IN/OUT instructions
 *   - data space 0x00-0x8FF (0x100-byte register window, then SRAM)
 * The hardware aliases I/O register n (n < 0x40) to data address n + 0x20.
 * avr8js — and therefore Chip.peek() — works entirely in data space, so
 * every address below is a data-space address derived from
 * avr/include/avr/iom328p.h (the authoritative chip header):
 *
 *   _SFR_IO8(n)   ->  n + 0x20
 *   _SFR_MEM8(n)  ->  n
 *
 * Every address that overlaps an avr8js peripheral config (portB/C/DConfig,
 * timer0/1/2Config, usart0Config, adcConfig, spiConfig, twiConfig,
 * eepromConfig, watchdogConfig, clockConfig) was cross-checked against
 * those configs and matches exactly.
 */
export const ioMap = {
  // ---- Ports (Uno: D = D0-D7, B = D8-D13, C = A0-A5) ----
  PINB: 0x23,
  DDRB: 0x24,
  PORTB: 0x25,
  PINC: 0x26,
  DDRC: 0x27,
  PORTC: 0x28,
  PIND: 0x29,
  DDRD: 0x2a,
  PORTD: 0x2b,

  // ---- Timer/Counter0 (8-bit; millis()/delay()/analogWrite run on it) ----
  TCCR0A: 0x44,
  TCCR0B: 0x45,
  TCNT0: 0x46,
  OCR0A: 0x47,
  OCR0B: 0x48,
  TIFR0: 0x35,
  TIMSK0: 0x6e,

  // ---- Timer/Counter1 (16-bit; tone()/Servo run on it) ----
  TCCR1A: 0x80,
  TCCR1B: 0x81,
  TCCR1C: 0x82,
  TCNT1L: 0x84,
  TCNT1H: 0x85,
  ICR1L: 0x86,
  ICR1H: 0x87,
  OCR1AL: 0x88,
  OCR1AH: 0x89,
  OCR1BL: 0x8a,
  OCR1BH: 0x8b,
  TIFR1: 0x36,
  TIMSK1: 0x6f,

  // ---- Timer/Counter2 (8-bit; used by tone()) ----
  TCCR2A: 0xb0,
  TCCR2B: 0xb1,
  TCNT2: 0xb2,
  OCR2A: 0xb3,
  OCR2B: 0xb4,
  TIFR2: 0x37,
  TIMSK2: 0x70,

  // ---- USART0 (Serial) ----
  UCSR0A: 0xc0,
  UCSR0B: 0xc1,
  UCSR0C: 0xc2,
  UBRR0L: 0xc4,
  UBRR0H: 0xc5,
  UDR0: 0xc6,

  // ---- ADC ----
  ADMUX: 0x7c,
  ADCSRA: 0x7a,
  ADCSRB: 0x7b,
  ADCL: 0x78,
  ADCH: 0x79,
  DIDR0: 0x7e,

  // ---- External interrupts (INT0 = D2, INT1 = D3) ----
  EICRA: 0x69,
  EIMSK: 0x3d,
  EIFR: 0x3c,

  // ---- Pin-change interrupts (groups: port B, port C, port D) ----
  PCICR: 0x68,
  PCIFR: 0x3b,
  PCMSK0: 0x6b,
  PCMSK1: 0x6c,
  PCMSK2: 0x6d,

  // ---- SPI ----
  SPCR: 0x4c,
  SPSR: 0x4d,
  SPDR: 0x4e,

  // ---- TWI (I2C) ----
  TWBR: 0xb8,
  TWSR: 0xb9,
  TWAR: 0xba,
  TWDR: 0xbb,
  TWCR: 0xbc,
  TWAMR: 0xbd,

  // ---- EEPROM (1 KB on the 328P) ----
  EECR: 0x3f,
  EEDR: 0x40,
  EEARL: 0x41,
  EEARH: 0x42,

  // ---- Watchdog / reset source / clock ----
  WDTCSR: 0x60,
  MCUSR: 0x54,
  CLKPR: 0x61,
  OSCCAL: 0x66,

  // ---- General I/O registers, status, stack pointer ----
  GPIOR0: 0x3e,
  GPIOR1: 0x4a,
  GPIOR2: 0x4b,
  SREG: 0x5f,
  SPH: 0x5e,
  SPL: 0x5d,
} as const satisfies Record<string, number>;

export type IoRegister = keyof typeof ioMap;

/**
 * ATmega2560 (Arduino Mega) register map — Mega-specific DATA-SPACE addresses.
 *
 * Same addressing convention as the 328P map above: data-space addresses from
 * avr/include/avr/iomxx0_1.h (_SFR_IO8(n) -> n + 0x20, _SFR_MEM8(n) -> n).
 * The 2560 keeps the 328P's low I/O layout and adds extended registers:
 * ports H/J/K/L at 0x100-0x10B, timers 3-5 at 0x90/0xA0/0x120, USART1-3 at
 * 0xC8/0xD0/0x130, EICRB 0x6A, and TIFR/TIMSK for all six timers.
 */
export const megaIoMap = {
  // ---- External interrupts (INT0-3 on port D, INT4-7 on port E) ----
  EICRA: 0x69,
  EICRB: 0x6a,
  EIMSK: 0x3d,
  EIFR: 0x3c,

  // ---- Timer interrupt flags / masks (timer blocks themselves: see below) ----
  TIFR0: 0x35,
  TIFR1: 0x36,
  TIFR2: 0x37,
  TIFR3: 0x38,
  TIFR4: 0x39,
  TIFR5: 0x3a,
  TIMSK0: 0x6e,
  TIMSK1: 0x6f,
  TIMSK2: 0x70,
  TIMSK3: 0x71,
  TIMSK4: 0x72,
  TIMSK5: 0x73,

  // ---- Timer/Counter3 (16-bit) ----
  TCCR3A: 0x90,
  TCCR3B: 0x91,
  TCCR3C: 0x92,
  TCNT3L: 0x94,
  TCNT3H: 0x95,
  ICR3L: 0x96,
  ICR3H: 0x97,
  OCR3AL: 0x98,
  OCR3AH: 0x99,
  OCR3BL: 0x9a,
  OCR3BH: 0x9b,
  OCR3CL: 0x9c,
  OCR3CH: 0x9d,

  // ---- Timer/Counter4 (16-bit) ----
  TCCR4A: 0xa0,
  TCCR4B: 0xa1,
  TCCR4C: 0xa2,
  TCNT4L: 0xa4,
  TCNT4H: 0xa5,
  ICR4L: 0xa6,
  ICR4H: 0xa7,
  OCR4AL: 0xa8,
  OCR4AH: 0xa9,
  OCR4BL: 0xaa,
  OCR4BH: 0xab,
  OCR4CL: 0xac,
  OCR4CH: 0xad,

  // ---- Timer/Counter5 (16-bit) ----
  TCCR5A: 0x120,
  TCCR5B: 0x121,
  TCCR5C: 0x122,
  TCNT5L: 0x124,
  TCNT5H: 0x125,
  ICR5L: 0x126,
  ICR5H: 0x127,
  OCR5AL: 0x128,
  OCR5AH: 0x129,
  OCR5BL: 0x12a,
  OCR5BH: 0x12b,
  OCR5CL: 0x12c,
  OCR5CH: 0x12d,

  // ---- USART1 (Serial1) ----
  UCSR1A: 0xc8,
  UCSR1B: 0xc9,
  UCSR1C: 0xca,
  UBRR1L: 0xcc,
  UBRR1H: 0xcd,
  UDR1: 0xce,

  // ---- USART2 (Serial2) ----
  UCSR2A: 0xd0,
  UCSR2B: 0xd1,
  UCSR2C: 0xd2,
  UBRR2L: 0xd4,
  UBRR2H: 0xd5,
  UDR2: 0xd6,

  // ---- USART3 (Serial3) ----
  UCSR3A: 0x130,
  UCSR3B: 0x131,
  UCSR3C: 0x132,
  UBRR3L: 0x134,
  UBRR3H: 0x135,
  UDR3: 0x136,

  // ---- Extended ports H, J, K, L (0x100-0x10B; no port I on the 2560) ----
  PINH: 0x100,
  DDRH: 0x101,
  PORTH: 0x102,
  PINJ: 0x103,
  DDRJ: 0x104,
  PORTJ: 0x105,
  PINK: 0x106,
  DDRK: 0x107,
  PORTK: 0x108,
  PINL: 0x109,
  DDRL: 0x10a,
  PORTL: 0x10b,
} as const satisfies Record<string, number>;

export type MegaIoRegister = keyof typeof megaIoMap;