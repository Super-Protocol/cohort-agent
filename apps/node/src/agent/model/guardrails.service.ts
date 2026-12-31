import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { guardrailsConfigHash, guardrailsConfigNames } from '@cohort-agent/peer-attestation';
import {
  type ArchivedGuardrails,
  type GuardrailsFacts,
  type GuardrailsMessage,
  type GuardrailsOutcome,
  guardrailsAnswerSchema,
} from '@cohort-agent/schemas';
import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';

import { type GuardrailsLocation, NODE_CONFIG, type NodeConfig } from '../../config/node-config.js';
import { SessionRecorders } from '../../receipts/session-recorders.service.js';
import { ModelUnavailableError } from './model.port.js';

/**
 * The route the sidecar answers its own library version on — `main.py`'s
 * `VERSION_PATH`, and the one path in that container the library does not serve.
 */
const GUARDRAILS_VERSION_PATH = '/internal/version';

/** How often the version is asked for while the sidecar is still coming up, and the timeout of each ask. */
const VERSION_POLL_INTERVAL_MS = 500;

/** Used where a configuration carries no deadline of its own, which is every test fixture. */
const DEFAULT_START_TIMEOUT_MS = 120_000;

/** What one rails pass established, as the `agent.model.call` receipt records it. */
export interface GuardrailsVerdict {
  readonly outcome: GuardrailsOutcome;
  /** The ids of the input rails that fired, from the sidecar's log. Never text. */
  readonly inputRails: readonly string[];
  readonly outputRails: readonly string[];
  /**
   * The completion the agent gets. `null` for `blocked`: a blocked model step
   * returned no completion, and the sidecar's refusal sentence is a sentence
   * this application does not put in a typed document (ADR-010 §8.3).
   */
  readonly text: string | null;
}

/** How the node reaches the Confidential Router, handed to a rails pass to use. */
export type RouterCall = (messages: readonly GuardrailsMessage[]) => Promise<string>;

/**
 * NeMo Guardrails, as the node meets it (ADR-010 §8).
 *
 * Four jobs, and the order of them is the point:
 *
 *  1. **At start-up, check the hash.** The rails configuration is mounted from
 *     the pack's Secret and `trust.model.guardrails.configHash` is the officer's
 *     signature over it. A directory that does not hash to that value stops the
 *     node, as a policy set that does not match its manifest does: a deployment
 *     that ran rails nobody approved would be making the one claim this issue
 *     exists to make, falsely.
 *  1a. **At start-up, ask the sidecar which library version it runs**, and stop
 *     the node when the pack names another (ADR-010 §8a, closed by SUP-1384).
 *     Every `agent.model.call` receipt records that version, and until this check
 *     existed it was a claim the officer signed rather than an observation — a
 *     pack left naming an older release recorded a version the image does not
 *     run. The check waits the sidecar out rather than reading once, because the
 *     two containers start together; a sidecar that never answers stops the node
 *     too, because a pack that signs rails is a deployment whose every model call
 *     has to go through them.
 *  2. **Send each completion through the sidecar.** The sidecar runs the input
 *     rails, asks for the completion through the loopback relay below — which is
 *     the node, on the channel its own evidence check pinned — and runs the
 *     output rails before answering.
 *  3. **Answer the relay, and only while a completion is in flight.** The relay
 *     is not a service the sidecar may call whenever it likes: it is open for the
 *     duration of one completion the node itself started, and closed otherwise.
 *     That is what keeps a loopback port inside this Pod from being a
 *     general-purpose proxy to the Router.
 *
 * Point 3 is also why completions through the rails are serialised. The node
 * makes them one at a time already — a batch of notes is awaited before the next
 * — and serialising them is what lets the relay say, of every request it
 * receives, which completion it belongs to.
 */
@Injectable()
export class GuardrailsService implements OnModuleInit {
  readonly #logger = new Logger(GuardrailsService.name);
  #facts: GuardrailsFacts | null = null;
  #archived: ArchivedGuardrails | null = null;
  /** The completion currently in flight: what the node asked for, and what came back. */
  #inFlight: InFlightCompletion | null = null;
  /** The tail of the queue of completions waiting for the relay to be free. */
  #queue: Promise<unknown> = Promise.resolve();

  constructor(
    @Inject(NODE_CONFIG) private readonly config: NodeConfig,
    @Inject(SessionRecorders) private readonly recorders: SessionRecorders,
  ) {}

  async onModuleInit(): Promise<void> {
    const declared = this.config.model?.guardrails;
    if (declared === undefined) {
      // Either no model dependency at all — every laboratory — or a pack that
      // declares one and no rails. Both are states this node reports rather than
      // compensates for: the facts stay `null` and nothing claims rails ran.
      if (this.config.model !== null) {
        this.#logger.warn('this pack declares a model dependency and no rails; model calls run without guardrails');
      }
      return;
    }

    const directory = this.config.guardrails;
    if (directory === null) {
      throw new ModelUnavailableError(
        'this pack signs a rails configuration and COHORT_GUARDRAILS_DIR names no directory it was mounted at',
      );
    }
    const { hash, files } = await guardrailsConfigHash(readGuardrailsConfig(directory.directory));
    if (hash !== declared.configHash) {
      throw new ModelUnavailableError(
        `the rails configuration mounted at ${directory.directory} hashes to ${hash}, and the officer signed ` +
          `${declared.configHash}; a node does not run rails nobody approved`,
      );
    }

    await this.#assertLibraryVersion(directory, declared.version);

    this.#facts = { version: declared.version, configHash: declared.configHash, lastOutcome: null };
    this.#archived = { version: declared.version, configHash: declared.configHash, files };
    // Archived for the same reason the policy set is: a published bundle has to
    // be able to say which rails a conclusion was reached under, and a reference
    // to a mounted Secret is a reference to something that no longer exists by
    // the time anybody checks (ADR-010 §8.3).
    await this.recorders.recordGuardrails(this.#archived);
    this.#logger.log(
      `rails loaded: NeMo Guardrails ${declared.version}, configuration ${declared.configHash} ` +
        `(${files.length} file(s)) from ${directory.directory}`,
    );
  }

  /**
   * The version the sidecar reports, held to the one the officer signed.
   *
   * It polls because the node and the sidecar come up together and the sidecar's
   * own start-up is seconds rather than milliseconds (ADR-010 Q22). Both failures
   * stop the node and the messages say which: a version that disagrees is a pack
   * nobody updated, and a sidecar that never answered is a Pod whose rails half is
   * not there — and a pack that signs rails admits no model call that skipped
   * them, so neither is a state to run in.
   */
  async #assertLibraryVersion(sidecar: GuardrailsLocation, declared: string): Promise<void> {
    const deadline = Date.now() + (sidecar.startTimeoutMs ?? DEFAULT_START_TIMEOUT_MS);
    let waited = false;
    for (;;) {
      const reported = await this.#reportedVersion(sidecar.url);
      if (reported !== null) {
        if (reported !== declared) {
          throw new ModelUnavailableError(
            `the guardrails sidecar runs NeMo Guardrails ${reported}, and the officer signed ${declared}; ` +
              'every model call records the signed version, so a node does not run a library the pack does not name',
          );
        }
        if (waited) this.#logger.log(`the guardrails sidecar at ${sidecar.url} answered NeMo Guardrails ${reported}`);
        return;
      }
      if (Date.now() >= deadline) {
        throw new ModelUnavailableError(
          `the guardrails sidecar at ${sidecar.url} did not report its library version within ` +
            `${sidecar.startTimeoutMs ?? DEFAULT_START_TIMEOUT_MS} ms; this pack signs rails, so there is no ` +
            'model call this node could make without it',
        );
      }
      if (!waited) {
        waited = true;
        this.#logger.log(`waiting for the guardrails sidecar at ${sidecar.url} to report its library version`);
      }
      await new Promise((resolve) => setTimeout(resolve, VERSION_POLL_INTERVAL_MS));
    }
  }

  /**
   * One ask, or `null` where the sidecar is not up yet or answered something this
   * route does not answer.
   *
   * Every failure collapses to `null` rather than to a message, because the caller
   * is in a loop whose only question is whether a version arrived; what an
   * operator needs is the one message the loop writes when it gives up.
   */
  async #reportedVersion(url: string): Promise<string | null> {
    try {
      const response = await fetch(new URL(GUARDRAILS_VERSION_PATH, url), {
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(VERSION_POLL_INTERVAL_MS),
      });
      if (!response.ok) return null;
      const body: unknown = await response.json();
      const version = (body as { version?: unknown } | null)?.version;
      return typeof version === 'string' && version !== '' ? version : null;
    } catch {
      return null;
    }
  }

  /** The facts the standards table and `verify` state, or `null` where no rails run. */
  get facts(): GuardrailsFacts | null {
    return this.#facts;
  }

  /** Whether a completion has to travel through the sidecar. */
  get enabled(): boolean {
    return this.#facts !== null;
  }

  /**
   * One completion, through the input rails, the Router and the output rails.
   *
   * `call` is how the node reaches the Router; it is passed in rather than
   * injected so that this service never holds the model client, and so the relay
   * can only ever reach the endpoint for a completion that is in flight.
   */
  async complete(messages: readonly GuardrailsMessage[], call: RouterCall): Promise<GuardrailsVerdict> {
    const sidecar = this.config.guardrails;
    if (sidecar === null || this.#facts === null) {
      throw new ModelUnavailableError('a completion was sent through rails this deployment does not run');
    }
    // `#queue` is settled-or-resolved by construction: every link is appended
    // with both outcomes swallowed, so one failed rails pass does not fail the
    // completion queued behind it.
    const run = this.#queue.then(() => this.#throughRails(sidecar.url, messages, call));
    this.#queue = run.then(
      () => undefined,
      () => undefined,
    );
    return await run;
  }

  /**
   * The relay, as `POST /internal/model/complete` serves it.
   *
   * Refuses outside a completion, which is the whole of its access control: the
   * caller is in this Pod by construction (the node binds 127.0.0.1), so what is
   * left to establish is not *who* is asking but *why*, and the only acceptable
   * why is a completion the node itself is waiting on.
   */
  async relay(messages: readonly GuardrailsMessage[]): Promise<string> {
    const inFlight = this.#inFlight;
    if (inFlight === null) {
      throw new ModelUnavailableError('the model relay is open only while the node is waiting on a completion');
    }
    // Whether *this* call is the one the node asked for. A rails configuration that
    // rewrote the prompt — a configuration without `passthrough`, or an input rail
    // that edits rather than stops — would otherwise have its rewrite recorded as
    // `passed` with a prompt hash the agent never asked for. The node holds both
    // sides, so it compares them rather than trusting the configuration to be the
    // committed one (ADR-010 §8a item 5).
    if (sameMessages(messages, inFlight.requested)) inFlight.asRequested = true;
    const text = await inFlight.call(messages);
    inFlight.produced.push(text);
    return text;
  }

  async #throughRails(
    url: string,
    messages: readonly GuardrailsMessage[],
    call: RouterCall,
  ): Promise<GuardrailsVerdict> {
    const inFlight: InFlightCompletion = { call, requested: messages, produced: [], asRequested: false };
    this.#inFlight = inFlight;
    try {
      const answer = await this.#ask(url, messages);
      const verdict = verdictOf(answer, inFlight.produced, inFlight.asRequested);
      this.#facts = this.#facts === null ? null : { ...this.#facts, lastOutcome: verdict.outcome };
      return verdict;
    } finally {
      this.#inFlight = null;
    }
  }

  async #ask(url: string, messages: readonly GuardrailsMessage[]): Promise<unknown> {
    // `model` is required by the library's request schema and is the model name
    // out of the signed pack: the sidecar calls nothing with it — the relay does
    // that — but a sidecar whose log named a different model than the receipt
    // would be two documents about one call.
    const body = {
      model: this.config.model?.name ?? 'unnamed',
      messages: messages.map((message) => ({ role: message.role, content: message.content })),
      guardrails: { options: { log: { activated_rails: true } } },
    };
    let response: Response;
    try {
      response = await fetch(new URL('/v1/chat/completions', url), {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(body),
      });
    } catch {
      // An unreachable sidecar is an ERROR of the model step and never a
      // conclusion (ADR-010 §8.1): `ClinicAgentService` counts the batch as
      // refused and the bundle says so, where a completion that skipped the
      // rails would be a conclusion reached under rails nobody ran.
      throw new ModelUnavailableError(`the guardrails sidecar at ${url} could not be reached`);
    }
    if (!response.ok) {
      throw new ModelUnavailableError(`the guardrails sidecar at ${url} answered ${response.status}`);
    }
    try {
      return await response.json();
    } catch {
      throw new ModelUnavailableError(`the guardrails sidecar at ${url} answered something that is not JSON`);
    }
  }
}

/**
 * What a rails pass did, from the sidecar's log and from what the node observed
 * on both sides of it.
 *
 * The log decides `blocked`: a rail that stopped the generation sets `stop`, and
 * the answer's text is then the configuration's refusal rather than a completion
 * — both arrive as HTTP 200, so nothing else tells them apart.
 *
 * `altered` is decided by the node and not by the log, in both directions:
 *
 *  - **The prompt.** `asRequested` is whether any relay call during this pass
 *    carried exactly the messages the node built. A rails configuration that
 *    rewrote the prompt did not ask the model what the agent asked, and a receipt
 *    that called that `passed` would name a prompt hash the agent never asked
 *    for. Phrased as "any call", because an LLM-backed rail asks its judge
 *    question first and the real question second.
 *  - **The completion.** The texts the Router produced during this pass are known
 *    here exactly, because the relay collected them; an answer that is none of
 *    them is an answer an output rail rewrote.
 *
 * Neither is read out of the library's log, which would mean reading the executed
 * actions — and those carry the text of everything the rails looked at.
 */
export function verdictOf(
  answer: unknown,
  produced: readonly string[],
  /** Whether the model was asked what the node asked for. `false` where no call was made. */
  asRequested: boolean,
): GuardrailsVerdict {
  const parsed = guardrailsAnswerSchema.safeParse(answer);
  if (!parsed.success) {
    throw new ModelUnavailableError(
      'the guardrails sidecar answered without the rails log, so a refusal cannot be told from a completion',
    );
  }
  const rails = parsed.data.guardrails.log.activated_rails;
  const named = (type: string): string[] => rails.filter((rail) => rail.type === type).map((rail) => rail.name);
  const inputRails = named('input');
  const outputRails = named('output');
  const text = parsed.data.choices[0]?.message.content ?? '';

  if (rails.some((rail) => rail.stop) || produced.length === 0) {
    // `produced.length === 0` is the second way to be blocked and it is not
    // theoretical: a configuration can answer from a rail without ever reaching
    // the model, and an answer the model never produced is not a completion.
    return { outcome: 'blocked', inputRails, outputRails, text: null };
  }
  if (!asRequested || !produced.includes(text)) {
    return { outcome: 'altered', inputRails, outputRails, text };
  }
  return { outcome: 'passed', inputRails, outputRails, text };
}

/**
 * The completion the relay is open for.
 *
 * `asRequested` is the one mutable field and the relay is the only writer: it is
 * set the moment a call carries the messages the node built, and read once the
 * pass is over. Mutable rather than derived, because the relay sees each call as
 * it happens and the alternative — keeping every relayed prompt to compare
 * afterwards — would hold note text in this service for the length of a pass.
 */
interface InFlightCompletion {
  readonly call: RouterCall;
  /** The messages the node built for this completion, as it sent them to the sidecar. */
  readonly requested: readonly GuardrailsMessage[];
  /** What the Router produced, in order, for every call the rails made. */
  readonly produced: string[];
  asRequested: boolean;
}

/** Whether two message lists are the same prompt: same roles, same text, same order. */
function sameMessages(left: readonly GuardrailsMessage[], right: readonly GuardrailsMessage[]): boolean {
  return (
    left.length === right.length &&
    left.every((message, index) => message.role === right[index]?.role && message.content === right[index]?.content)
  );
}

/**
 * The rails configuration as it was mounted.
 *
 * Synchronous and `statSync`-checked for one reason: a Kubernetes Secret volume
 * is a directory of symlinks beside a timestamped data directory, so "every file
 * here" has to mean "every name that is not the volume's own bookkeeping, and
 * that resolves to a regular file". `guardrailsConfigNames` drops the
 * bookkeeping; this drops a directory somebody mounted inside the mount.
 */
export function readGuardrailsConfig(directory: string): { path: string; bytes: Uint8Array }[] {
  const files: { path: string; bytes: Uint8Array }[] = [];
  try {
    for (const name of guardrailsConfigNames(readdirSync(directory))) {
      const path = join(directory, name);
      if (!statSync(path).isFile()) continue;
      files.push({ path: name, bytes: new Uint8Array(readFileSync(path)) });
    }
  } catch (cause) {
    // One message for the whole read, including a `stat` of a dangling link: the
    // node is about to refuse to start, and what the operator needs is which
    // directory and why, not which syscall.
    throw new ModelUnavailableError(
      `the rails configuration at ${directory} cannot be read: ${(cause as Error).message}`,
    );
  }
  if (files.length === 0) {
    throw new ModelUnavailableError(`the rails configuration at ${directory} holds no file`);
  }
  return files;
}
