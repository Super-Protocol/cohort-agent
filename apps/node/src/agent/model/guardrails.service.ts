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

import { NODE_CONFIG, type NodeConfig } from '../../config/node-config.js';
import { SessionBundleService } from '../../receipts/session-bundle.service.js';
import { ModelUnavailableError } from './model.port.js';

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
 * Three jobs, and the order of them is the point:
 *
 *  1. **At start-up, check the hash.** The rails configuration is mounted from
 *     the pack's Secret and `trust.model.guardrails.configHash` is the officer's
 *     signature over it. A directory that does not hash to that value stops the
 *     node, as a policy set that does not match its manifest does: a deployment
 *     that ran rails nobody approved would be making the one claim this issue
 *     exists to make, falsely.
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
  /** The completion currently in flight, and the texts the Router produced for it. */
  #inFlight: { readonly call: RouterCall; readonly produced: string[] } | null = null;
  /** The tail of the queue of completions waiting for the relay to be free. */
  #queue: Promise<unknown> = Promise.resolve();

  constructor(
    @Inject(NODE_CONFIG) private readonly config: NodeConfig,
    @Inject(SessionBundleService) private readonly bundle: SessionBundleService,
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

    this.#facts = { version: declared.version, configHash: declared.configHash, lastOutcome: null };
    this.#archived = { version: declared.version, configHash: declared.configHash, files };
    // Archived for the same reason the policy set is: a published bundle has to
    // be able to say which rails a conclusion was reached under, and a reference
    // to a mounted Secret is a reference to something that no longer exists by
    // the time anybody checks (ADR-010 §8.3).
    await this.bundle.recordGuardrails(this.#archived);
    this.#logger.log(
      `rails loaded: NeMo Guardrails ${declared.version}, configuration ${declared.configHash} ` +
        `(${files.length} file(s)) from ${directory.directory}`,
    );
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
    const text = await inFlight.call(messages);
    inFlight.produced.push(text);
    return text;
  }

  async #throughRails(
    url: string,
    messages: readonly GuardrailsMessage[],
    call: RouterCall,
  ): Promise<GuardrailsVerdict> {
    const produced: string[] = [];
    this.#inFlight = { call, produced };
    try {
      const answer = await this.#ask(url, messages);
      const verdict = verdictOf(answer, produced);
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
 * What a rails pass did, from the sidecar's log and from what the Router
 * produced for it.
 *
 * The log decides `blocked`: a rail that stopped the generation sets `stop`, and
 * the answer's text is then the configuration's refusal rather than a completion
 * — both arrive as HTTP 200, so nothing else tells them apart.
 *
 * What the node itself observed decides `altered`: the texts the Router produced
 * during this completion are known here exactly, because the relay collected
 * them. An answer that is none of them is an answer an output rail rewrote. This
 * is deliberately not read out of the library's log, which would mean reading the
 * executed actions — and those carry the text of everything the rails looked at.
 */
export function verdictOf(answer: unknown, produced: readonly string[]): GuardrailsVerdict {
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
  if (!produced.includes(text)) {
    return { outcome: 'altered', inputRails, outputRails, text };
  }
  return { outcome: 'passed', inputRails, outputRails, text };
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
