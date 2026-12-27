import type { ModelCompletion, ModelEndpointFacts, ModelPort } from '../model/model.port.js';

/**
 * A model that does not answer until the test says so.
 *
 * It exists for one assertion: that a `CohortCriteria` is acknowledged **before** the agent has
 * read anything. A run against the live Confidential Router is one planning call plus a call per
 * batch of notes, and the caller is waiting on a pinned channel whose headers timeout is 15 s, so
 * an acknowledgement that waited for the run would fail on the stand and pass in a suite whose
 * model answers in microseconds. Holding the first completion open is how that difference is made
 * visible in milliseconds.
 */
export class GatedModel implements ModelPort {
  #release: (() => void) | null = null;
  readonly #open: Promise<void>;
  #held = 0;

  constructor(private readonly behind: ModelPort) {
    this.#open = new Promise<void>((resolve) => {
      this.#release = resolve;
    });
  }

  /** Let every held and future completion through. */
  release(): void {
    this.#release?.();
  }

  /** How many completions have been asked for while the gate was shut. */
  get held(): number {
    return this.#held;
  }

  async endpoint(): Promise<ModelEndpointFacts> {
    return await this.behind.endpoint();
  }

  async complete(request: { system: string; user: string }): Promise<ModelCompletion> {
    this.#held += 1;
    await this.#open;
    return await this.behind.complete(request);
  }
}
