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
