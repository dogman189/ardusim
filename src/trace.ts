/**
 * Pin-transition trace formatting.
 *
 * Single source of truth for the trace line the CLI prints on stderr
 * (--pins): one line per real PIN-register level change, stamped with
 * simulated chip time (never wall clock).
 */
export function formatPinChange(pin: number, level: 0 | 1, simTimeMs: number): string {
  return `[${simTimeMs}ms] pin ${pin} -> ${level ? "HIGH" : "LOW"}`;
}
