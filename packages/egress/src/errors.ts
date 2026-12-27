/** Raised when the peer transport is handed an envelope the rules did not produce. */
export class EgressBypassError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EgressBypassError';
  }
}
