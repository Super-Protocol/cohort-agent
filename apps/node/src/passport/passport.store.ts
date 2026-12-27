import type { PassportChain, PassportClaims } from '@cohort-agent/schemas';
import { Injectable } from '@nestjs/common';

/** A chain this node was admitted under, kept so the task can be delegated onward. */
export interface RememberedPassport {
  /** The chain exactly as it was presented, root first. */
  chain: PassportChain;
  /** The claims of the link addressed to this node — the scope it may delegate from. */
  leaf: PassportClaims;
  /** The `jti` of the root: the chain a session budget counts against (Q13). */
  chainId: string;
  /** The caller that presented it, by hostname, for the log and the receipts. */
  callerHost: string;
}

/**
 * The passports this node holds, by task.
 *
 * A node that was admitted under a passport and then brings in a third party delegates from
 * **that** passport and from nothing else (ADR-005 item 3): the Clinic's token to a lab is a
 * child of Pharma's, which is why the lab can never obtain more than Pharma's request carried.
 * Holding the chain rather than the leaf alone is deliberate — the whole chain has to travel,
 * or a receiver cannot check the narrowing it is being asked to trust.
 *
 * Nothing here outlives the token it holds: a lookup past `exp` answers `null` and drops the
 * entry, so an expired passport cannot be delegated from even if the process has been up for
 * days.
 */
@Injectable()
export class PassportStore {
  readonly #byTask = new Map<string, RememberedPassport>();

  remember(passport: RememberedPassport, now = Date.now()): void {
    // Sweep on write rather than on a timer: a long-lived node admits many tasks and nothing
    // else would ever drop the ones whose tokens have since expired.
    for (const [taskId, held] of this.#byTask) {
      if (held.leaf.exp * 1000 <= now) this.#byTask.delete(taskId);
    }
    this.#byTask.set(passport.leaf.task.id, passport);
  }

  find(taskId: string, now = Date.now()): RememberedPassport | null {
    const held = this.#byTask.get(taskId);
    if (held === undefined) return null;
    if (held.leaf.exp * 1000 <= now) {
      this.#byTask.delete(taskId);
      return null;
    }
    return held;
  }

  forget(taskId: string): void {
    this.#byTask.delete(taskId);
  }

  /** Every passport still held. The suites read it; the request path does not. */
  live(now = Date.now()): readonly RememberedPassport[] {
    return [...this.#byTask.values()].filter((held) => held.leaf.exp * 1000 > now);
  }
}
