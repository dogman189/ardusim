/**
 * Host->chip serial input pump shared by chip assemblies.
 *
 * Bytes queue in a FIFO until the sketch enables RX, then arrive one at a
 * time paced at the sketch's baud rate (the emulated UART buffers no deeper).
 * Unbounded in v1 — see the serial-input design doc.
 */

/** The slice of an emulated USART the pump feeds. */
export interface SerialRxTarget {
  readonly rxEnable: boolean;
  readonly rxBusy: boolean;
  writeByte(byte: number): void;
}

export class SerialPump {
  private pendingInput: Uint8Array | null = null;
  private pendingOffset = 0;

  /** Queue host bytes; bytes already queued but unconsumed are kept in order. */
  write(data: Uint8Array): void {
    if (data.length === 0) return;
    // Copy into the pump's own buffer: stdin chunks are libuv-owned and may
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
  pump(usart: SerialRxTarget): void {
    if (this.pendingInput === null || this.pendingOffset >= this.pendingInput.length) {
      return;
    }
    if (!usart.rxEnable || usart.rxBusy) {
      return;
    }
    usart.writeByte(this.pendingInput[this.pendingOffset++]);
  }
}
