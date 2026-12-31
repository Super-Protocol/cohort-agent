import { type EndpointVerdict, PeerVerifier, sha256OfJson, sha256OfText } from '@cohort-agent/peer-attestation';
import type { ModelEndpointSettings, ModelSamplingSettings } from '@cohort-agent/schemas';
import { Inject, Injectable, Logger } from '@nestjs/common';

import { NODE_CONFIG, type NodeConfig } from '../../config/node-config.js';
import { SessionBundleService } from '../../receipts/session-bundle.service.js';
import { SettingsService } from '../../settings/settings.service.js';
import { GuardrailsService } from './guardrails.service.js';
import {
  ModelBlockedError,
  type ModelCompletion,
  type ModelEndpointFacts,
  type ModelGuardrails,
  type ModelPort,
  ModelUnavailableError,
} from './model.port.js';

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
    @Inject(GuardrailsService) private readonly guardrails: GuardrailsService,
    @Inject(SettingsService) private readonly settings: SettingsService,
  ) {}

  async endpoint(): Promise<ModelEndpointFacts> {
    const model = this.#model();
    // The cached facts are only this endpoint's. An officer who moved the endpoint
    // through the console moved what has to be verified, and answering with the
    // previous host's digest would be reporting an attestation of somewhere else
    // in every `agent.model.call` receipt that followed (ADR-010 §5.2).
    if (this.#facts !== null && this.#facts.host === model.hostname && this.#facts.model === model.name) {
      return this.#facts;
    }

    const verdict: EndpointVerdict = await this.verifier.verifyModelEndpoint({
      hostname: model.hostname,
      cloud: model.cloud,
      cloudBuild: model.cloudBuild,
    });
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

  /**
   * One completion, through the rails where this deployment runs any.
   *
   * The rails pass is the sidecar's and the Router call stays here: the sidecar
   * is handed `#chat` and reaches the endpoint only through it, so the pinned
   * channel, the evidence check, the API key and the sampling settings are
   * untouched by a rails configuration (ADR-010 §8.1).
   *
   * A completion a rail stopped is a `ModelBlockedError` carrying what the rails
   * did, so the agent can write the span for the call it made and then handle it
   * as a refused note. It is not a `ModelUnavailableError`, because asking a
   * blocked prompt a second time is asking to be blocked a second time.
   */
  async complete(request: { system: string; user: string }): Promise<ModelCompletion> {
    const messages = [
      { role: 'system' as const, content: request.system },
      { role: 'user' as const, content: request.user },
    ];
    // The facts, read before the pass rather than asserted after it: they are the
    // version and the hash the officer signed, and a deployment that runs no rails
    // has none, which is how this call stays exactly what it was before ADR-010 §8.
    const facts = this.guardrails.facts;
    if (facts === null) return await this.#chat(messages);

    // Every call the rails made, in order. A local rather than a field on this
    // client: `GuardrailsService` serialises rails passes, but a field read after
    // an await is a field a second pass could have written, and the hashes a
    // receipt carries are not a thing to leave to a reader's reasoning about
    // scheduling.
    const produced: ModelCompletion[] = [];
    const verdict = await this.guardrails.complete(messages, async (railsMessages) => {
      const completion = await this.#chat(railsMessages);
      produced.push(completion);
      return completion.text;
    });
    // The last one is the completion the rails answered from: an LLM-backed rail
    // asks first and the generation follows it. A configuration whose rails made
    // several calls is one this span under-reports, which is why the committed set
    // is local and deterministic (`guardrails/config.yml`).
    const completion = produced.at(-1) ?? null;
    const guardrails: ModelGuardrails = {
      version: facts.version,
      configHash: facts.configHash,
      outcome: verdict.outcome,
      inputRails: verdict.inputRails,
      outputRails: verdict.outputRails,
    };
    if (verdict.outcome === 'blocked' || verdict.text === null) {
      // The prompt hash of the request that was stopped. An input rail stops a
      // completion before the Router is reached, so there may be no call to hash:
      // the request the node built is hashed here rather than there, so a blocked
      // span still names what was asked for.
      throw new ModelBlockedError(guardrails, completion?.promptHash ?? (await this.#promptHash(messages)));
    }
    return {
      // The text the rails answered with, which for `altered` is not the text the
      // Router produced — and the completion hash is of what the agent received,
      // because that is what it went on to parse.
      text: verdict.text,
      promptHash: completion?.promptHash ?? (await this.#promptHash(messages)),
      completionHash: await sha256OfText(verdict.text),
      guardrails,
    };
  }

  /** One call to the Router on the pinned channel. The rails never see this. */
  async #chat(
    messages: readonly { role: 'system' | 'user' | 'assistant'; content: string }[],
  ): Promise<ModelCompletion> {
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

    const body = this.#body(messages);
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
    return { text, promptHash, completionHash: await sha256OfText(text), guardrails: null };
  }

  /**
   * The request body, built in one place because two things hash it: the call
   * itself, and a prompt a rail stopped before any call was made.
   */
  #body(messages: readonly { role: string; content: string }[]): Record<string, unknown> {
    const model = this.#model();
    const sampling = this.#sampling();
    return {
      model: model.name,
      // Sampling comes from the settings in force — the pack's at generation 0 —
      // and is recorded in docs/local-agent.md, because "the same criteria lead to
      // the same decision across runs" is a claim about these four numbers as much
      // as about the prompts. The session bundle archives the document they came
      // from, so a reader can check the claim against the run (§5.2).
      temperature: sampling.temperature,
      top_p: sampling.topP,
      seed: sampling.seed,
      max_tokens: sampling.maxOutputTokens,
      messages: messages.map((message) => ({ role: message.role, content: message.content })),
    };
  }

  #promptHash(messages: readonly { role: string; content: string }[]): Promise<string> {
    return sha256OfJson(this.#body(messages) as never);
  }

  /**
   * The endpoint and the model name **in force**, not the pack's own.
   *
   * An officer may move either through the console, and the change is a signed
   * generation with a `settings.applied` receipt behind it (ADR-010 §5.2). Read
   * on every call rather than held, for the reason the boundary is: a client that
   * cached would be a client calling an endpoint this organization has stopped
   * approving.
   *
   * It is still the pack that decides whether this deployment reaches a model at
   * all — generation 0's settings are derived from it and a pack with no
   * `trust.model` yields a document with no `model` section, which no settings
   * change can add.
   */
  #model(): ModelEndpointSettings {
    const model = this.settings.model;
    if (model === undefined) {
      /* Two different configurations and two different diagnoses. A pack with no
         `trust.model` is a deployment that reaches no model and must not be given
         one — the laboratories. A pack that declares a model and no
         `trust.modelEndpoint` is a deployment that was meant to reach one and
         cannot say where it is, which is a misconfiguration somebody has to fix:
         rounding the second into the first would send whoever reads the log
         looking for a dependency that is right there in the pack. */
      throw new ModelUnavailableError(
        this.config.model === null
          ? 'this organization pack declares no model dependency'
          : 'this organization pack declares no model endpoint for the model dependency it carries',
      );
    }
    return model;
  }

  /** The four numbers in force, which an operator may move (ADR-010 §5.2). */
  #sampling(): ModelSamplingSettings {
    const sampling = this.settings.sampling;
    if (sampling === undefined) {
      throw new ModelUnavailableError('this organization pack declares no model dependency');
    }
    return sampling;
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
