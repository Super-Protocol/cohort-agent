import { type EndpointVerdict, PeerVerifier, sha256OfJson, sha256OfText } from '@cohort-agent/peer-attestation';
import type { PackModel } from '@cohort-agent/schemas';
import { Inject, Injectable, Logger } from '@nestjs/common';

import { NODE_CONFIG, type NodeConfig } from '../../config/node-config.js';
import { SessionBundleService } from '../../receipts/session-bundle.service.js';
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
@Injectable()
export class RouterModelClient implements ModelPort {
  readonly #logger = new Logger(RouterModelClient.name);
  #facts: ModelEndpointFacts | null = null;

  constructor(
    @Inject(NODE_CONFIG) private readonly config: NodeConfig,
    @Inject(PeerVerifier) private readonly verifier: PeerVerifier,
    @Inject(SessionBundleService) private readonly bundle: SessionBundleService,
  ) {}

  async endpoint(): Promise<ModelEndpointFacts> {
    if (this.#facts !== null) return this.#facts;

    const model = this.#model();
    const verdict: EndpointVerdict = await this.verifier.verifyModelEndpoint();
    if (verdict.outcome !== 'VERIFIED') {
      throw new ModelUnavailableError(`${verdict.outcome} at ${verdict.stage} (${verdict.reason}): ${verdict.detail}`);
    }

    // The endpoint's own evidence, archived so `verify` step 9 can re-check it rather than take
    // the `agent.model.call` receipt's word for the digest it names.
    await this.bundle.recordModelEndpoint(verdict.endpoint);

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
    // Both pack reads up front, and the credential before anything is opened: reading it inside the
    // request below would surface a missing key as "the endpoint could not be reached", which is the
    // one diagnosis nobody could act on.
    const apiKey = this.#apiKey();
    const facts = await this.endpoint();

    // A channel is discarded when its leaf changes or when it is closed, and
    // `verifyModelEndpoint` is the only thing that opens one. So a missing channel
    // means the endpoint has to be verified again, not that the model is gone for
    // the life of this process: the facts are forgotten and one fresh pass is
    // made, which re-pins the leaf and re-checks the evidence and the digest.
    let channel = this.verifier.channelFor(facts.host);
    if (channel === null) {
      this.#facts = null;
      await this.endpoint();
      channel = this.verifier.channelFor(facts.host);
    }
    if (channel === null) {
      throw new ModelUnavailableError(`the pinned channel to ${facts.host} could not be re-established`);
    }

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

    // A completion that never left is a `ModelUnavailableError` like any other, and for the same
    // reason the caller needs: `ClinicAgentService` asks once more for an endpoint it could not
    // reach, and a note lost to a dropped connection is a note out of the cohort
    // reading as a wrong count rather than as the outage it was (SUP-1278). This channel retries
    // only GET and HEAD, so a POST that fails in transit arrives here as undici's own `TypeError`
    // and nothing else would wrap it.
    //
    // The message is fixed, as the status branch below is: whatever a failure carries from outside
    // the perimeter is not something this code path puts in a log line.
    let response: Response;
    try {
      response = await channel.fetch(new URL(`${model.basePath}/chat/completions`, channel.origin), {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
          authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(body),
      });
    } catch {
      throw new ModelUnavailableError(`${facts.host} could not be reached for ${model.basePath}/chat/completions`);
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

  #model(): PackModel {
    const model = this.config.model;
    if (model === null) {
      throw new ModelUnavailableError('this organization pack declares no model dependency');
    }
    return model;
  }

  /**
   * The Router API key, from the pack's unsigned `credentials` sibling rather than from `model`.
   *
   * Two reads rather than one because the key is not part of what the officer signed: it is a
   * credential, and a credential inside the signed trust section is copied into the published
   * session bundle verbatim (SUP-1296). Asked for by `complete`, which sends it, and not by
   * `endpoint`, which verifies the endpoint without sending anything a credential belongs in.
   *
   * The pack schema requires the key exactly when `trust.model` is present, so a deployment cannot
   * reach this with one and not the other; the check is here for the suites, which build a
   * `NodeConfig` by hand.
   */
  #apiKey(): string {
    const apiKey = this.config.modelApiKey;
    if (apiKey === null) {
      throw new ModelUnavailableError('this deployment carries no Router API key beside its model dependency');
    }
    return apiKey;
  }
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
