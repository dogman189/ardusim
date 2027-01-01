/**
 * Minimal Intel HEX decoder.
 *
 * Records:
 * - 00 data: bytes written at segmentBase + recordOffset.
 * - 01 EOF: ignored.
 * - 04 extended linear address: segment base becomes (upper word) << 16,
 *   enough for the 256 KB flash of an ATmega2560.
 * - 05 start linear address: ignored (not emitted by avr-objcopy).
 * - anything else: throws.
 *
 * The returned flash image packs little-endian byte pairs, matching how
 * avr8js stores instructions in its Uint16Array progMem. Its length covers
 * the highest decoded byte address (at least one word).
 */

export function decodeHex(hex: string): Uint16Array {
  let segmentBase = 0;
  let image = new Uint8Array(0);
  let maxByteAddr = -1;

  const ensureCapacity = (end: number): void => {
    if (end <= image.length) return;
    let size = Math.max(2, image.length * 2);
    while (size < end) size *= 2;
    const next = new Uint8Array(size);
    next.set(image);
    image = next;
  };

  for (const line of hex.split("\n")) {
    if (!line.startsWith(":")) continue;
    const length = parseInt(line.slice(1, 3), 16);
    const offset = parseInt(line.slice(3, 7), 16);
    const type = parseInt(line.slice(7, 9), 16);
    const dataByte = (i: number): number =>
      parseInt(line.slice(9 + i * 2, 11 + i * 2), 16);

    if (type === 0x00) {
      const start = segmentBase + offset;
      ensureCapacity(start + length);
      for (let i = 0; i < length; i++) {
        const addr = start + i;
        image[addr] = dataByte(i);
        if (addr > maxByteAddr) maxByteAddr = addr;
      }
    } else if (type === 0x01) {
      // End-of-file record.
    } else if (type === 0x04) {
      segmentBase = ((dataByte(0) << 8) | dataByte(1)) * 0x10000;
    } else if (type === 0x05) {
      // Start linear address record; not emitted by avr-objcopy.
    } else {
      throw new Error(`unsupported Intel HEX record type 0x${type.toString(16)}`);
    }
  }

  const words = new Uint16Array(Math.max(1, Math.floor(maxByteAddr / 2) + 1));
  for (let i = 0; i < words.length; i++) {
    const lo = image[2 * i] ?? 0;
    const hi = image[2 * i + 1] ?? 0;
    words[i] = lo | (hi << 8);
  }
  return words;
}
