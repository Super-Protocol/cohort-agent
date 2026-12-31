import { hostnameSchema, type McpFacts, type NodeFacts } from '@cohort-agent/schemas';
import { Inject, Injectable, Logger } from '@nestjs/common';

import { GuardrailsService } from '../agent/model/guardrails.service.js';
import { RECORDS, type RecordsPort } from '../agent/records.client.js';
import { NODE_CONFIG, type NodeConfig } from '../config/node-config.js';
import { NodeIdentityService } from '../identity/node-identity.service.js';
import { RECEIPT_RECORDER } from '../receipts/receipts.port.js';
import { SessionProjection } from '../session/session-projection.service.js';
import { SessionViewService } from '../session/session-view.service.js';
import { standardLibraryVersions } from './installed-version.js';
import { type FactSources, nodeFactsOf } from './node-facts.js';

/** The receipt side of the node, as far as the facts need it (`receipts.port.ts`). */
interface RecorderFacts {
  readonly receiptKey: { readonly kid: string };
}

/**
 * What this node is running of each standard, gathered from the node itself
 * (ADR-010 §9, SUP-1387).
 *
 * Denis asked on 2026-12-31 that the standards this product is built on be
 * visible in it, "but reasonably". Reasonably is one table on the Overview and a
 * chip where each standard acts — and the whole weight of that promise rests on
 * this class: **every row is a fact this node serves about itself**. A table of
 * logos would have needed no endpoint at all.
 *
 * So each value is read where it already lives — the officer-signed pack, the
 * `policy.loaded` receipt, this process's own keys and identity, the records
 * server over loopback — and nothing here is composed from a chart value, a
 * default or a constant that a dependency bump would leave behind
 * ({@link standardLibraryVersions}). What cannot be established is absent, and
 * the screen says "not in this deployment" rather than showing a version this
 * Pod may not contain.
 *
 * The library versions are read once, in the constructor: they cannot change
 * inside a process, and a console read that touched the file system on every
 * poll would be a read that can fail for a reason the reader cannot act on.
 */
@Injectable()
export class NodeFactsService {
  readonly #logger = new Logger(NodeFactsService.name);
  readonly #libraries = standardLibraryVersions();

  constructor(
    @Inject(NODE_CONFIG) private readonly config: NodeConfig,
    @Inject(NodeIdentityService) private readonly identity: NodeIdentityService,
    @Inject(SessionViewService) private readonly sessions: SessionViewService,
    @Inject(SessionProjection) private readonly projection: SessionProjection,
    @Inject(RECEIPT_RECORDER) private readonly recorder: RecorderFacts,
    @Inject(RECORDS) private readonly records: RecordsPort,
    @Inject(GuardrailsService) private readonly guardrails: GuardrailsService,
  ) {}

  /** The facts document, as `GET /internal/console/facts` serves it. */
  async facts(now: Date = new Date()): Promise<NodeFacts> {
    const policy = this.sessions.policyView();
    const provider = this.config.identityProvider;

    const sources: FactSources = {
      libraries: this.#libraries,
      pack: {
        hostname: this.config.hostname,
        evidenceDigest: this.config.boundary.evidenceDigest,
        cloud: this.config.boundary.cloud,
        cloudBuild: this.config.boundary.cloudBuild,
        identityProvider: provider === null ? null : { issuer: provider.issuer, clientId: provider.clientId },
      },
      policy: policy === undefined ? null : { hash: policy.hash, cedarLangVersion: policy.cedarLangVersion },
      identity: { spiffeId: this.identity.spiffeId, instance: this.config.instance },
      receipts: { keyKid: this.recorder.receiptKey.kid, count: this.projection.receipts.length },
      records: await this.#recordsFacts(),
      lastObservedBy: this.#lastObservedBy(),
      /* The rails as the service that loaded them reports them (SUP-1394): it
         recomputed the hash of the mounted configuration at start-up and refused
         to start on a mismatch, so a version here is a version this Pod is
         running. `null` where the pack signs no rails, and the row then says
         "not in this deployment" rather than naming a library nobody installed. */
      guardrails: this.guardrails.facts,
    };
    return nodeFactsOf(sources, now);
  }

  /**
   * What the records server answered, or nothing.
   *
   * A laboratory whose pack names no dataset has no records server, and a server
   * that cannot be reached is the same absence from this screen's point of view:
   * the row is about what this node *has*, and the deployment's health is the
   * Session Room's subject, not the standards table's. Logged at debug, because a
   * node with no records server would otherwise log a warning on every poll of
   * the Overview.
   */
  async #recordsFacts(): Promise<McpFacts | null> {
    if (this.records.serverFacts === undefined) return null;
    try {
      return await this.records.serverFacts();
    } catch (cause) {
      this.#logger.debug(`the records server served no facts for the standards table: ${messageOf(cause)}`);
      return null;
    }
  }

  /**
   * The last peer that attested this node and then completed a handshake with it.
   *
   * A responder-side `handshake.outcome`, whatever the outcome was: a caller
   * verifies the callee's Deployment Evidence over a pinned channel *before* it
   * sends an exchange request (ADR-001 item 1), so a decision this node reached
   * about a caller is a decision taken after that caller read this node's
   * evidence and accepted it. A node does not attest itself (ADR-009), and this
   * is the nearest thing it honestly holds.
   *
   * The hostname is checked rather than trusted into the document: it arrives off
   * a receipt attribute, and a value that is not a hostname would otherwise make
   * the whole facts document fail to parse — one unusual caller taking the
   * Overview down with it.
   */
  #lastObservedBy(): { hostname: string; at: Date } | null {
    for (const outcome of [...this.projection.outcomes].reverse()) {
      if (outcome.side !== 'responder') continue;
      if (!hostnameSchema.safeParse(outcome.hostname).success) continue;
      return { hostname: outcome.hostname, at: outcome.at };
    }
    return null;
  }
}

function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
