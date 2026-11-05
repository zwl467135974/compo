/**
 * Cooperative cancellation for the engine's long walks — the ≤44 ms budget:
 * kernels consult a cheap flag at scanline/block granularity (one 24 MP row
 * costs tens of µs, so the overshoot stays far inside the budget), while the
 * caller installs the check from its own cancel source (the MCP request's
 * AbortSignal, CLI SIGINT). Dependency-free — compose.ts and the kernels
 * must stay node-import-free (the dual-target rule). Only ONE call scope can
 * hold the check: the MCP/CLI wrapper installs it around its await and
 * clears it after; nothing else is running concurrently (single-threaded).
 */
export class CancelledError extends Error {
  constructor() {
    super('cancelled by the caller');
    this.name = 'CancelledError';
  }
}

type Check = () => boolean;
let check: Check | null = null;

/** Installs the cancel source for the current call scope (null clears it). */
export function setCancelCheck(fn: Check | null): void {
  check = fn;
}

/** Kernels call this at scanline/block granularity — never per pixel. */
export function throwIfCancelled(): void {
  if (check !== null && check()) throw new CancelledError();
}
