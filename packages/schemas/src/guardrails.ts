import { z } from 'zod';

import { sha256Schema } from './common.js';

/**
 * The documents the `guardrails` sidecar and the node exchange (ADR-010 §8).
 *
 * Three of them, and the split between them is the design:
 *
 *  - `modelRelayRequestSchema` / `modelRelayAnswerSchema` — the node's loopback
 *    relay. Messages in, text out, and nothing else: the sampling settings, the
 *    API key, the hostname and the pinned channel are the node's, out of the
 *    signed pack. A relay that accepted sampling settings would let a rails
 *    configuration change how a model is sampled without re-signing the pack it
 *    is sampled under, and the reproducibility claim of `docs/local-agent.md` is
 *    a claim about those four numbers.
 *  - `guardrailsAnswerSchema` — the subset of NeMo Guardrails' own answer the
 *    node reads. Loose, because it is the library's document and not ours, and
 *    narrow on purpose: the library's generation log carries each rail's
 *    executed actions, their parameters and their return values, which in this
 *    application is note text. The node reads three fields per rail and rebuilds
 *    a `GuardrailsVerdict` from them, so nothing else can travel into a receipt.
 *  - `guardrailsFactsSchema` — what the standards table and `verify` state about
 *    the rails a node runs (ADR-010 §9, SUP-1387).
 */

/** What a rails pass did to one completion, in the words ADR-010 §8.3 fixes. */
export const GUARDRAILS_OUTCOMES = ['passed', 'blocked', 'altered'] as const;
export const guardrailsOutcomeSchema = z.enum(GUARDRAILS_OUTCOMES);
export type GuardrailsOutcome = z.infer<typeof guardrailsOutcomeSchema>;

/**
 * A rail's id, as the configuration names it — `regex check input`.
 *
 * Bounded by a pattern rather than taken as a string, because this is the one
 * value that crosses from the sidecar's answer into a published receipt: a
 * library that one day put a sentence where a flow name is would otherwise put
 * it in a bundle. Lower-case words, digits and the few separators a flow name
 * uses, and nothing longer than a name.
 */
export const guardrailsRailIdSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9 ._:-]{0,63}$/, 'must be a rails flow id of at most 64 characters');

export const GUARDRAILS_MESSAGE_ROLES = ['system', 'user', 'assistant'] as const;

export const guardrailsMessageSchema = z
  .object({ role: z.enum(GUARDRAILS_MESSAGE_ROLES), content: z.string() })
  .strict();
export type GuardrailsMessage = z.infer<typeof guardrailsMessageSchema>;

/**
 * `POST /internal/model/complete` — the node's loopback relay, as the sidecar's
 * provider calls it.
 *
 * The bound on the array is not ceremony: the node's own prompts are two
 * messages, and a rails configuration that asked the Router for a conversation
 * would be asking it to pay for one. Sixteen leaves room for an LLM-backed rail's
 * few-shot prompt and refuses anything that looks like a transcript.
 */
export const modelRelayRequestSchema = z.object({ messages: z.array(guardrailsMessageSchema).min(1).max(16) }).strict();
export type ModelRelayRequest = z.infer<typeof modelRelayRequestSchema>;

export const modelRelayAnswerSchema = z.object({ text: z.string() }).strict();
export type ModelRelayAnswer = z.infer<typeof modelRelayAnswerSchema>;

/**
 * The three fields of one entry of NeMo Guardrails' generation log that the node
 * reads, and the whole of what it will read.
 *
 * `loose`, so the library may add fields without this failing; the node never
 * looks at the ones it did not name. `stop` is the library's own word for "this
 * rail ended the generation", which is what makes an outcome `blocked` — an
 * answer whose text is the configuration's refusal and an answer that is a
 * completion are both HTTP 200, so the log is the only thing that tells them
 * apart, and a node that could not tell them apart would file a refusal as a
 * conclusion.
 */
export const guardrailsActivatedRailSchema = z.looseObject({
  type: z.string(),
  name: z.string(),
  stop: z.boolean(),
});

export const guardrailsAnswerSchema = z.looseObject({
  choices: z.array(z.looseObject({ message: z.looseObject({ content: z.string() }) })).min(1),
  guardrails: z.looseObject({
    log: z.looseObject({ activated_rails: z.array(guardrailsActivatedRailSchema) }),
  }),
});
export type GuardrailsAnswer = z.infer<typeof guardrailsAnswerSchema>;

/**
 * What the node knows about its own rails: the library version pinned in the
 * sidecar image and the hash of the configuration the officer signed.
 *
 * `null` where the pack names no model, which is every laboratory: the container
 * is in the Pod so that one version has one digest, and it is inert there
 * (ADR-010 §8.4). The honesty rule of SUP-1388 lives on this type — a chip and a
 * standards-table row appear only where these facts do.
 */
export const guardrailsFactsSchema = z
  .object({
    version: z.string().min(1).max(32),
    configHash: sha256Schema,
    /** The outcome of the last completion this node sent through the rails, or `null` before the first. */
    lastOutcome: guardrailsOutcomeSchema.nullable(),
  })
  .strict();
export type GuardrailsFacts = z.infer<typeof guardrailsFactsSchema>;

/**
 * The rails configuration as the session bundle archives it (ADR-010 §8.3).
 *
 * The hash and the per-file digests, never the files: a rails configuration is
 * the officer's and travels in the pack, and what a sceptic needs from a
 * published bundle is the ability to say which rails a conclusion was reached
 * under — which is this document and the `agent.model.call` spans agreeing.
 */
export const archivedGuardrailsSchema = z
  .object({
    version: z.string().min(1).max(32),
    configHash: sha256Schema,
    files: z.array(z.object({ path: z.string().min(1), sha256: sha256Schema }).strict()).min(1),
  })
  .strict();
export type ArchivedGuardrails = z.infer<typeof archivedGuardrailsSchema>;
