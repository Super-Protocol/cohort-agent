import {
  type EndpointVerdict,
  PeerVerifier,
  type PinnedChannel,
  sha256OfJson,
  sha256OfText,
} from '@cohort-agent/peer-attestation';
import type { PackModel } from '@cohort-agent/schemas';
import { Inject, Injectable, Logger } from '@nestjs/common';

import { NODE_CONFIG, type NodeConfig } from '../../config/node-config.js';
import { type ModelCompletion, type ModelEndpointFacts, type ModelPort, ModelUnavailableError } from './model.port.js';

/**
 * The Confidential Router, reached as architecture 5.3 describes it.
 *
 * The order matters and is the whole reason this is not a plain `fetch`:
 *
 *  1. `PeerVerifier.verifyModelEndpoint()` pins the TLS leaf, verifies the
 *     endpoint's Deployment Evidence over that very channel against the roots the
 *     privacy officer pinned, and checks the digest is one the pack approves. It
 *     is the same pass a peer gets, with one difference — the hardware-bound
 *     signer requirement is waived, because the Router runs on frozen production
 *     whose evidence signer is not hardware-bound today.
 *  2. Every completion travels on the channel that was pinned by that check. Not
 *     a second connection to the same hostname: the window between a check and a
 *     use is the gap pinning exists to close.
 *
 * The waiver is recorded rather than assumed away: `signerHardwareBound` is what
 * was observed, `ClinicAgentService` puts it in every `agent.model.call` receipt,
 * and `verify` prints `model endpoint signer: not hardware-bound` for it
 * (ADR-006 decision 6 step 9). The voice-over may say the model is reached over a
 * verified confidential endpoint; it may not say the endpoint is attested like
 * the laboratories.
 *
 * The receipt is the agent's and not this client's on purpose: a model call is a
 * step of the agent's run, so the run accounts for it whatever reaches the
 * endpoint — the same rule as for the tool calls (`ClinicAgentService`).
 */
/** How many times a completion that never reached an answer is sent again. */
const SEND_ATTEMPTS = 3;

@Injectable()
export class RouterModelClient implements ModelPort {
  readonly #logger = new Logger(RouterModelClient.name);
  #facts: ModelEndpointFacts | null = null;

  constructor(
    @Inject(NODE_CONFIG) private readonly config: NodeConfig,
    @Inject(PeerVerifier) private readonly verifier: PeerVerifier,
  ) {}

  async endpoint(): Promise<ModelEndpointFacts> {
    if (this.#facts !== null) return this.#facts;

    const model = this.#model();
    const verdict: EndpointVerdict = await this.verifier.verifyModelEndpoint();
    if (verdict.outcome !== 'VERIFIED') {
      throw new ModelUnavailableError(`${verdict.outcome} at ${verdict.stage} (${verdict.reason}): ${verdict.detail}`);
    }

    const facts: ModelEndpointFacts = {
      host: verdict.endpoint.hostname,
      model: model.name,
      evidenceDigest: verdict.endpoint.evidenceDigest,
      signerHardwareBound: verdict.endpoint.signerBinding.hardwareBound === true,
    };
    if (!facts.signerHardwareBound) {
      // Said out loud in the log as well as in the receipt: the one waived check
      // in this application should be visible to whoever is watching it run.
      this.#logger.warn(`model endpoint ${facts.host}: evidence signer is not hardware-bound (waived, ADR-004 item 6)`);
    }
    this.#facts = facts;
    return facts;
  }

  async complete(request: { system: string; user: string }): Promise<ModelCompletion> {
    const model = this.#model();
    const facts = await this.endpoint();

    const body = {
      model: model.name,
      // Sampling comes from the pack and is recorded in docs/local-agent.md, because
      // "the same criteria lead to the same decision across runs" is a claim about
      // these four numbers as much as about the prompts.
      temperature: model.sampling.temperature,
      top_p: model.sampling.topP,
      seed: model.sampling.seed,
      max_tokens: model.sampling.maxOutputTokens,
      messages: [
        { role: 'system', content: request.system },
        { role: 'user', content: request.user },
      ],
    };
    const promptHash = await sha256OfJson(body as never);
    const init = {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        authorization: `Bearer ${model.apiKey}`,
      },
      body: JSON.stringify(body),
    };

    // A send that never reached an answer is sent again; what the endpoint answered is final.
    //
    // The same division SUP-1279 drew at the handshake, and for the same reason: a connection that
    // failed is a fact about a moment, an answer is a fact about the endpoint. It matters here
    // because a run is one call per note — 120 of them over the committed corpus — so a single
    // dropped connection took a note out of the cohort and made the number on screen 46 instead of
    // 47 (SUP-1280, measured: one `fetch failed` in 360 live calls). A non-2xx, a body with no
    // completion in it and a channel that cannot be re-pinned are answers, and none of them is
    // sent again. Each attempt re-acquires the channel, so an attempt after one that died is made
    // on a channel that was re-pinned rather than on the dead one.
    let response: Response | null = null;
    for (let attempt = 1; response === null; attempt += 1) {
      const channel = await this.#channel(facts.host);
      try {
        response = await channel.fetch(new URL(`${model.basePath}/chat/completions`, channel.origin), init);
      } catch (cause) {
        if (attempt >= SEND_ATTEMPTS) {
          throw new ModelUnavailableError(`${facts.host} could not be reached: ${messageOf(cause)}`);
        }
        this.#logger.warn(
          `the completion to ${facts.host} did not reach an answer (${messageOf(cause)}); asking again`,
        );
      }
    }
    if (!response.ok) {
      // The status and nothing from the body: an error body from a model endpoint
      // is the one place prose could re-enter this code path from outside.
      throw new ModelUnavailableError(
        `${facts.host} answered ${response.status} for ${model.basePath}/chat/completions`,
      );
    }

    const text = completionTextOf(await response.json());
    return { text, promptHash, completionHash: await sha256OfText(text) };
  }

  /**
   * The pinned channel to the endpoint, re-established if it is gone.
   *
   * A channel is discarded when its leaf changes or when it is closed, and
   * `verifyModelEndpoint` is the only thing that opens one. So a missing channel
   * means the endpoint has to be verified again, not that the model is gone for
   * the life of this process: the facts are forgotten and one fresh pass is
   * made, which re-pins the leaf and re-checks the evidence and the digest.
   */
  async #channel(host: string): Promise<PinnedChannel> {
    let channel = this.verifier.channelFor(host);
    if (channel === null) {
      this.#facts = null;
      await this.endpoint();
      channel = this.verifier.channelFor(host);
    }
    if (channel === null) {
      throw new ModelUnavailableError(`the pinned channel to ${host} could not be re-established`);
    }
    return channel;
  }

  #model(): PackModel {
    const model = this.config.model;
    if (model === null) {
      throw new ModelUnavailableError('this organization pack declares no model dependency');
    }
    return model;
  }
}

function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

/** The one field of an OpenAI-compatible answer this application reads. */
function completionTextOf(answer: unknown): string {
  const choices = (answer as { choices?: unknown }).choices;
  if (!Array.isArray(choices) || choices.length === 0) {
    throw new ModelUnavailableError('the completion carried no choices');
  }
  const content = (choices[0] as { message?: { content?: unknown } }).message?.content;
  if (typeof content !== 'string') {
    throw new ModelUnavailableError('the completion carried no text content');
  }
  return content;
}
