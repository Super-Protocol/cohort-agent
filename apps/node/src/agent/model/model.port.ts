/**
 * The seam between the agent and the Confidential Router.
 *
 * One method, because the agent only ever does one thing with a model: send a
 * system prompt and a user prompt and get text back. Keeping it this small is
 * what lets the end-to-end suite run the whole agent against a deterministic
 * stand-in without the agent knowing, and it is also why there is no streaming
 * variant — a partially-arrived completion is not a typed document.
 */
export interface ModelCompletion {
  /** The completion text. Stays inside the perimeter; only its hash is recorded. */
  readonly text: string;
  /** `sha256/<base64url>` over the canonical form of the request. */
  readonly promptHash: string;
  readonly completionHash: string;
  /**
   * What the rails did to this completion, or `null` in a deployment that runs
   * none (ADR-010 §8.3).
   *
   * On the completion rather than beside it because the receipt for a model call
   * is written in one place, from one object: an agent that had to ask a second
   * service what the rails did could write a span saying `passed` about a
   * completion that was altered.
   */
  readonly guardrails: ModelGuardrails | null;
}

/** The rails facts an `agent.model.call` span records. Ids and an outcome; never text. */
export interface ModelGuardrails {
  readonly version: string;
  readonly configHash: string;
  readonly outcome: 'passed' | 'blocked' | 'altered';
  readonly inputRails: readonly string[];
  readonly outputRails: readonly string[];
}

export interface ModelEndpointFacts {
  readonly host: string;
  readonly model: string;
  readonly evidenceDigest: string;
  /** What the endpoint's evidence signer actually was. `false` for the Router today. */
  readonly signerHardwareBound: boolean;
}

export interface ModelPort {
  /**
   * Verify the endpoint and report what it is. Called before the first completion
   * and cheap afterwards; a node that cannot verify its model endpoint does not
   * call it (ADR-004 item 6).
   */
  endpoint(): Promise<ModelEndpointFacts>;
  complete(request: { system: string; user: string }): Promise<ModelCompletion>;
}

export const MODEL = Symbol('MODEL');

export class ModelUnavailableError extends Error {
  constructor(message: string) {
    super(`the model endpoint is not usable: ${message}`);
    this.name = 'ModelUnavailableError';
  }
}

/**
 * A rail stopped this completion (ADR-010 §8.3).
 *
 * Not a `ModelUnavailableError`, and the difference is the one that matters to
 * the caller: an endpoint that could not be reached is asked once more, because
 * a note lost to a dropped connection reads as a wrong count rather than as the
 * outage it was (SUP-1278). A blocked prompt asked twice is blocked twice. The
 * agent handles this as it handles a refused note — the batch is counted as
 * refused and `notesRefused` says by how much — and the span for the call is
 * already written by then, with `guardrails.outcome: blocked` in it.
 */
export class ModelBlockedError extends Error {
  constructor(
    /** What the rails did, for the span the agent writes before it re-throws this. */
    readonly guardrails: ModelGuardrails,
    /** The hash of the request that was stopped, so the span names what was asked. */
    readonly promptHash: string,
  ) {
    const rails = [...guardrails.inputRails, ...guardrails.outputRails];
    super(`the completion was stopped by the rails${rails.length === 0 ? '' : `: ${rails.join(', ')}`}`);
    this.name = 'ModelBlockedError';
  }
}
