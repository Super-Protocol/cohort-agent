/**
 * Every failure this package reports, with the context the library does not give it.
 *
 * The WebAssembly binding of `@openmined/psi.js` surfaces every failure as `Error: Assertion
 * failed` or an embind `BindingError` whose text names a C++ type (measured in SUP-1239 and again
 * here: deserialising five arbitrary bytes throws `Assertion failed`, and a client/server flag
 * disagreement throws `BindingError: _emval_take_value has unknown type …`). Neither says what the
 * node was doing, so the node cannot put the library's message in a receipt and expect it to mean
 * anything. `PsiError` carries the step, so `psi.run` records a fact the reader can act on, and
 * keeps the library's own text in `libraryMessage` for a log line and nowhere else.
 */

/** Where a PSI session failed. The value is receipt-safe: it names a step, never a value. */
export type PsiStep =
  | 'load'
  | 'inputs'
  | 'guard'
  | 'setup'
  | 'round-1'
  | 'round-2'
  | 'cardinality'
  | 'frames'
  | 'state';

export interface PsiErrorOptions {
  readonly cause?: unknown;
  /** Facts about the call, never about the inputs: sizes and counts, never identifiers. */
  readonly context?: Readonly<Record<string, string | number | boolean>>;
}

export class PsiError extends Error {
  readonly step: PsiStep;
  readonly context: Readonly<Record<string, string | number | boolean>>;
  /** What the library said, verbatim. Useful in a log, useless in a receipt. */
  readonly libraryMessage: string | undefined;

  constructor(step: PsiStep, message: string, options: PsiErrorOptions = {}) {
    super(`psi ${step}: ${message}`);
    this.name = 'PsiError';
    this.step = step;
    this.context = options.context ?? {};
    this.libraryMessage = messageOf(options.cause);
    if (options.cause !== undefined) this.cause = options.cause;
  }
}

function messageOf(cause: unknown): string | undefined {
  if (cause === undefined) return undefined;
  if (cause instanceof Error) return `${cause.name}: ${cause.message}`;
  return String(cause);
}
