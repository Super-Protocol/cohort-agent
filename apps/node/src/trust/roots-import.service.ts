import { sha256OfText } from '@cohort-agent/boundary';
import { fingerprintOfRootPem, type PackTrust, type PinnedRoot } from '@cohort-agent/peer-attestation';
import { SPAN } from '@cohort-agent/receipts';
import type { ImportedRoot, RootImport, RootImported } from '@cohort-agent/schemas';
import { rootImportedSchema } from '@cohort-agent/schemas';
import { Inject, Injectable, Logger } from '@nestjs/common';

import type { ConsoleActor } from '../auth/console-actor.js';
import { ApplyUnavailable, UncheckableChange } from '../boundary/boundary-apply.service.js';
import { NODE_CONFIG, type NodeConfig } from '../config/node-config.js';
import { AppliedTrustService } from '../state/applied-trust.service.js';
import { LedgerService } from '../state/ledger.service.js';
import { OrganizationStateService } from '../state/organization-state.service.js';
import { StaleTrust } from './peers-apply.service.js';

/**
 * Importing a cloud root an officer pinned out of band (ADR-010 §4.4).
 *
 * The one step of the peers flow that does **not** happen in the console, and
 * this service is the shape of that fact. Pinning a root means verifying the TEE
 * quote embedded in its certificate against a live control plane; the verifier
 * that does it is BUSL-1.1 code confined to `apps/verify`, so it stays a
 * command-line step taken on an operator's machine by somebody who is answerable
 * for it (ADR-001 item 4). What reaches this node is the file that run wrote.
 *
 * ## What the enclave checks, and what it cannot
 *
 * It checks three things, all of them about the document rather than about the
 * cloud:
 *
 * - the **shape**, against `pinnedRootSchema`, before anything reads a field;
 * - that the recorded `fingerprint` is the fingerprint of the certificate beside
 *   it, which is the check that makes the other fields attributable to a
 *   certificate at all;
 * - that the pin-time verdict says `verified` on a `trusted` network — the same
 *   two assertions `TrustStore.load` holds the pack's own roots to, so a root
 *   that arrives here is held to the bar a root in a pack is.
 *
 * It cannot re-verify the quote, and the receipt says so: `root.imported` carries
 * `quote.verified_by: cli` and the screen reads "pinned with the command-line
 * tool". A console that implied otherwise would be claiming this enclave checked
 * a measurement it has no verifier for.
 *
 * ## It is a generation of the trust chain, not a side table
 *
 * The roots live in the same officer-signed `trust` section the peers and the
 * approved digests do, so an import is a new section, signed by the organization
 * signing key, linked to the generation before it, with a published receipt — the
 * same five steps a peers apply takes and in the same order (validate, sign,
 * record, switch), minus the fifth: an import widens nothing that is in force, so
 * there is nothing to close.
 */
@Injectable()
export class RootsImportService {
  readonly #log = new Logger(RootsImportService.name);

  constructor(
    @Inject(NODE_CONFIG) private readonly config: NodeConfig,
    @Inject(AppliedTrustService) private readonly applied: AppliedTrustService,
    @Inject(OrganizationStateService) private readonly state: OrganizationStateService,
    @Inject(LedgerService) private readonly ledger: LedgerService,
  ) {}

  get #idpEvidenceDigest(): string | undefined {
    return this.config.identityProvider?.evidence?.digest;
  }

  /**
   * Serialised by {@link AppliedTrustService.change} — **the chain's** queue and
   * not this service's.
   *
   * An import and a peers apply write the same chain, so a lock per service
   * would let the two read one generation, both pass the compare-and-swap and
   * both write the next number over one sealed slot.
   */
  async import(args: { request: RootImport; actor: ConsoleActor; token?: string }): Promise<RootImported> {
    return await this.applied.change(() => this.#import(args));
  }

  async #import(args: { request: RootImport; actor: ConsoleActor; token?: string }): Promise<RootImported> {
    const { request, actor } = args;
    if (!this.applied.durable) throw new ApplyUnavailable('no-identity-provider');

    const root = request.root as PinnedRoot;
    const pinnedRoot: ImportedRoot = { cloud: root.cloud, name: root.name, fingerprint: root.fingerprint };

    /* A retried request, not a second import — answered before the
       compare-and-swap, exactly as a retried peers apply is: a client whose first
       attempt timed out after the generation landed sends the same body with the
       same token, and the base it names has moved because that attempt
       succeeded (ADR-010 §6, replay). */
    const duplicate = this.applied.alreadyApplied({ tokenJti: actor.jti, change: { pinnedRoot } });
    if (duplicate !== undefined) {
      const { previousHash, receiptSpanId } = duplicate.record;
      if (previousHash === undefined || receiptSpanId === undefined) {
        // Unreachable: generation 0 is the only record with neither, and no import
        // produces generation 0.
        throw new Error(
          `trust generation ${duplicate.record.generation} was recorded without a link to the section before it`,
        );
      }
      return rootImportedSchema.parse({
        generation: duplicate.record.generation,
        trustHash: duplicate.record.trustHash,
        previousHash,
        receiptSpanId,
        cloud: pinnedRoot.cloud,
        fingerprint: pinnedRoot.fingerprint,
      } satisfies RootImported);
    }

    const inForce = this.applied.inForce;
    if (request.baseGeneration !== inForce.generation) {
      throw new StaleTrust(inForce.generation, inForce.trustHash);
    }

    const next = await this.#validate(inForce.trust, root);
    const reasonHash = await sha256OfText(request.reason);

    const { generation } = await this.applied.append({
      trust: next,
      change: { pinnedRoot },
      record: {
        name: SPAN.rootImported,
        at: new Date().toISOString(),
        actor: changeActorOf(actor, this.#idpEvidenceDigest),
        reasonHash,
      },
      reason: request.reason,
      ...(args.token === undefined ? {} : { token: args.token }),
    });

    /* In force with no `await` between it and the append, for the reason a peers
       apply has none: `append` has already moved what `GET /internal/trust/applied`
       serves, so the gate reads the new section from the next millisecond on. The
       replacement cannot fail here — `#validate` held this very root to the two
       assertions `replace` re-runs — and a failure would leave a generation on the
       claim that the next start loads, which is the right thing to lose. */
    await this.config.trust.replace(next);

    const spanId = this.ledger.emit({
      name: SPAN.rootImported,
      attributes: {
        'trust.previous_hash': inForce.trustHash,
        'trust.hash': this.applied.inForce.trustHash,
        'trust.signer_kid': this.applied.inForce.signerKid,
        'change.generation': generation,
        'change.reason_hash': reasonHash,
        'root.cloud': root.cloud,
        'root.fingerprint': root.fingerprint,
        /* The claim this route is careful about: the quote was verified by the
           command-line tool at pin time, on an operator's machine, and not by
           this enclave (ADR-010 §4.4). A receipt that left this out would let a
           reader take the import for an attestation. */
        'quote.verified_by': 'cli',
        'quote.kind': root.quoteVerdict.kind,
        ...(root.quoteVerdict.verdictHash === undefined ? {} : { 'quote.verdict_hash': root.quoteVerdict.verdictHash }),
        ...attributesOf(actor, this.#idpEvidenceDigest),
      },
    });
    await this.applied.attachReceipt(generation, spanId);
    await this.state.rememberActor(actor.subjectHash, actor.displayName);
    await this.ledger.flush();
    this.#log.log(
      `trust generation ${generation} of ${this.config.organization} pinned root ${root.fingerprint} for cloud ${root.cloud}`,
    );

    return rootImportedSchema.parse({
      generation,
      trustHash: this.applied.inForce.trustHash,
      previousHash: inForce.trustHash,
      receiptSpanId: spanId,
      cloud: root.cloud,
      fingerprint: root.fingerprint,
    } satisfies RootImported);
  }

  /**
   * The section this import produces, or the field that makes the document
   * unusable (422).
   *
   * Every refusal here is about the document and names the field a person can
   * act on, because this is a file somebody chose in a browser: a certificate
   * that does not parse, a fingerprint that is not the certificate's, a verdict
   * that did not pass, a network that was not trusted, and a root this
   * organization already pins.
   */
  async #validate(trust: PackTrust, root: PinnedRoot): Promise<PackTrust> {
    let fingerprint: string;
    try {
      fingerprint = await fingerprintOfRootPem(root.pem);
    } catch (cause) {
      throw new UncheckableChange(
        'root.pem',
        `that document's certificate does not parse: ${(cause as Error).message}`,
      );
    }
    if (fingerprint !== root.fingerprint) {
      throw new UncheckableChange(
        'root.fingerprint',
        `that document records fingerprint ${root.fingerprint} and the certificate in it is ${fingerprint}`,
      );
    }
    if (!root.quoteVerdict.verified) {
      throw new UncheckableChange(
        'root.quoteVerdict.verified',
        `${root.name} carries no verified TEE quote verdict, so nothing says this root is a confidential cloud's`,
      );
    }
    if (root.quoteVerdict.networkType !== 'trusted') {
      throw new UncheckableChange(
        'root.quoteVerdict.networkType',
        `${root.name} was pinned on network type "${root.quoteVerdict.networkType}" and only a root pinned on a trusted network may be imported`,
      );
    }
    if (trust.roots.some((pinned) => pinned.fingerprint === root.fingerprint && pinned.cloud === root.cloud)) {
      throw new UncheckableChange('root.fingerprint', `this organization already pins ${root.name} for ${root.cloud}`);
    }
    /* Appended rather than replacing the cloud's roots: a cloud has more than one
       root across a control-plane rotation, and every verification this node has
       already done was against the roots that are here. An import widens; it is
       not a way to take a root away. */
    return { ...trust, roots: [...trust.roots, root] };
  }
}

/** The actor, as the published receipt carries them (§2.3). */
function attributesOf(
  actor: ConsoleActor,
  idpEvidenceDigest: string | undefined,
): Record<string, string | number | boolean | string[]> {
  return {
    'actor.role': actor.role,
    'actor.subject_hash': actor.subjectHash,
    'actor.token_hash': actor.tokenHash,
    ...(actor.jti === undefined ? {} : { 'actor.token_jti': actor.jti }),
    ...(actor.authTime === undefined ? {} : { 'actor.auth_time': actor.authTime.toISOString() }),
    'idp.issuer': actor.issuer,
    ...(actor.kid === undefined ? {} : { 'idp.kid': actor.kid }),
    ...(actor.acr === undefined ? {} : { 'actor.acr': actor.acr }),
    ...(actor.amr === undefined ? {} : { 'actor.amr': [...actor.amr] }),
    ...(idpEvidenceDigest === undefined ? {} : { 'idp.evidence_digest': idpEvidenceDigest }),
  };
}

/** The same actor, as the durable record keeps them. */
function changeActorOf(actor: ConsoleActor, idpEvidenceDigest: string | undefined) {
  return {
    subjectHash: actor.subjectHash,
    role: actor.role,
    tokenHash: actor.tokenHash,
    ...(actor.jti === undefined ? {} : { tokenJti: actor.jti }),
    ...(actor.authTime === undefined ? {} : { authTime: actor.authTime.toISOString() }),
    ...(actor.acr === undefined ? {} : { acr: actor.acr }),
    ...(actor.amr === undefined ? {} : { amr: [...actor.amr] }),
    issuer: actor.issuer,
    ...(actor.kid === undefined ? {} : { idpKid: actor.kid }),
    ...(idpEvidenceDigest === undefined ? {} : { idpEvidenceDigest }),
  };
}
