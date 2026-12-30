import { randomUUID } from 'node:crypto';
import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';

import { boundarySlotsOf } from '@cohort-agent/boundary';
import {
  type BoundaryChangeRequest,
  type BoundaryProposal,
  type ConsoleBoundary,
  type ConsolePeer,
  type ConsolePeers,
  consoleBoundarySchema,
  consolePeersSchema,
  OUTPUT_KINDS,
  type PeerApprovalChangeRequest,
  type PeerApprovalProposal,
  type PolicySourceFile,
  type SessionStart,
  sessionStartSchema,
} from '@cohort-agent/schemas';
import { Inject, Injectable, Logger } from '@nestjs/common';

import { CohortDriverService } from '../agent/cohort-driver.service.js';
import { PharmaAgentService } from '../agent/pharma-agent.service.js';
import { BoundaryService } from '../boundary/boundary.service.js';
import { NODE_CONFIG, type NodeConfig } from '../config/node-config.js';
import { SessionProjection } from '../session/session-projection.service.js';
import { SessionViewService } from '../session/session-view.service.js';

/** A console write this node will not record, with the reason a person reads. */
export class ConsoleRejection extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConsoleRejection';
  }
}

/** Raised when the console is asked for a document the node has no session for. */
export class NoPolicyLoaded extends Error {
  constructor() {
    super('this node has loaded no signed policy set, so it has no boundary to show');
    this.name = 'NoPolicyLoaded';
  }
}

/**
 * Why a console write cannot change a boundary.
 *
 * The three things the Organization Console is about — the boundary, the peers
 * that may ask, and the versions approved for them — are the two documents a
 * privacy officer signs: the Cedar policy set and the `trust` section of the
 * organization pack. The node verifies both before it serves anything, archives
 * them verbatim into every session bundle, and `verify` replays every Cedar
 * decision against the set it finds there. A node that could edit either at
 * runtime would be a node whose receipts prove nothing about the rule they were
 * taken under — the one hole that makes the whole proof surface decorative.
 *
 * So the console's write path produces a **proposal**: a record of what somebody
 * asked for, against the meaning hash this deployment is running, which the node
 * serves back and never applies. Applying it is a human act — the officer signs a
 * new set, and the deployment is rolled onto it — and the design says so on the
 * screen ("Propose a change", "Download the signed set").
 *
 * A proposal lives as long as this process, deliberately: the durable record of a
 * boundary is the signed set, and a node that persisted its own pending changes
 * would be keeping organizational state outside anything the officer signed.
 *
 * The one console write that changes something now is starting a session, and it
 * changes nothing about what may happen — it runs the opening act the node already
 * runs at bootstrap, whose every step is still decided by the signed pack, the
 * boundary and the egress gateway.
 */
@Injectable()
export class ConsoleService {
  readonly #logger = new Logger(ConsoleService.name);
  readonly #boundaryProposals: BoundaryProposal[] = [];
  readonly #peerProposals: PeerApprovalProposal[] = [];
  #opening: Promise<unknown> | null = null;

  constructor(
    @Inject(NODE_CONFIG) private readonly config: NodeConfig,
    @Inject(BoundaryService) private readonly boundary: BoundaryService,
    @Inject(SessionViewService) private readonly sessions: SessionViewService,
    @Inject(SessionProjection) private readonly projection: SessionProjection,
    @Inject(CohortDriverService) private readonly driver: CohortDriverService,
    @Inject(PharmaAgentService) private readonly pharma: PharmaAgentService,
  ) {}

  /**
   * The boundary page: the sentence, the Cedar beside it, and what nobody has
   * signed yet.
   *
   * `policy` is the very document the board reads, so the console and the board
   * cannot disagree about which set is loaded; `slots` is read out of Cedar's own
   * JSON form of the policies, which is the form the meaning hash covers
   * (`boundarySlotsOf`); and `source` is the officer's text, read from the
   * directory the node loaded it from.
   */
  async boundaryPage(now: Date = new Date()): Promise<ConsoleBoundary> {
    const policy = this.sessions.policyView();
    if (policy === undefined) throw new NoPolicyLoaded();
    const set = this.boundary.engine.policySet;
    return consoleBoundarySchema.parse({
      version: '1',
      observedAt: now.toISOString(),
      policy,
      slots: boundarySlotsOf({ set, attributeClasses: this.config.attributeClasses }),
      source: await this.#policySource(),
      // Newest first: the console shows what is pending above what is older, and a
      // reader of a change history reads backwards from now.
      proposals: [...this.#boundaryProposals].reverse(),
    });
  }

  /**
   * Record a boundary change somebody asked for.
   *
   * What it checks is what the signed set makes checkable, and nothing more: an
   * output kind has to be one the published vocabulary names, and an attribute
   * class has to be one this organization's own signed entity set declares — the
   * rule is `resource.attributeClasses.containsAll(context.attributeClasses)`, so a
   * class with no entity behind it is not a class this boundary could ever permit,
   * and a proposal naming one would be a proposal no officer could sign. Narrowing
   * the list is a change like any other and is recorded.
   *
   * The floor is not range-checked beyond being a positive whole number. What is
   * too low is a judgement the officer makes, and a node that refused a number on
   * its own behalf would be making it for them.
   */
  proposeBoundaryChange(request: BoundaryChangeRequest, now: Date = new Date()): BoundaryProposal {
    const policy = this.sessions.policyView();
    if (policy === undefined) throw new NoPolicyLoaded();

    for (const kind of request.outputKinds ?? []) {
      if (!(OUTPUT_KINDS as readonly string[]).includes(kind)) {
        throw new ConsoleRejection(`"${kind}" is not an output kind this application produces`);
      }
    }
    const declared = new Set(this.config.attributeClasses);
    for (const attributeClass of request.attributeClasses ?? []) {
      if (!declared.has(attributeClass)) {
        throw new ConsoleRejection(
          `"${attributeClass}" is not an attribute class this organization's signed entity set declares`,
        );
      }
    }

    const proposal: BoundaryProposal = {
      id: randomUUID(),
      basePolicyHash: policy.hash,
      requestedBy: request.requestedBy,
      requestedAt: now.toISOString(),
      ...optional('note', request.note),
      change: {
        ...optional('minimum', request.minimum),
        ...optional('outputKinds', request.outputKinds),
        ...optional('attributeClasses', request.attributeClasses),
      },
      applied: false,
      signatureRequiredBy: this.config.officer.kid,
    };
    this.#boundaryProposals.push(proposal);
    this.#logger.log(`a boundary change was proposed against ${policy.hash} and applied to nothing`);
    return proposal;
  }

  /**
   * Who may ask this organization anything, and under which version.
   *
   * Both halves are the officer-signed pack's: a peer is here because the officer
   * approved it, and the digests beside it are the ones approved for it on the
   * build that collects its evidence. What the session added is this node's own
   * observation — the digest it saw, the decision the last handshake reached, and
   * the proposal it admitted — and each of those is absent until there is one.
   *
   * All three are read from the session projection, which keeps what this node
   * did for as long as the session. The last request used to be read from
   * `AdmittedExchangeStore` instead, and that store expires an agreement with
   * the gate's session lifetime — so the column was populated for fifteen minutes
   * after an exchange and empty for the rest of the deployment's life, which is
   * when a person actually opens the console (SUP-1347).
   */
  peersPage(now: Date = new Date()): ConsolePeers {
    const peers: ConsolePeer[] = this.config.peers.map((peer) => {
      const observed = this.projection.peers.find((candidate) => candidate.hostname === peer.hostname);
      // The last decision about this peer, in the order the receipts were written.
      const outcome = [...this.projection.outcomes].reverse().find((entry) => entry.hostname === peer.hostname);
      return {
        organization: peer.organization,
        displayName: peer.displayName,
        hostname: peer.hostname,
        cloud: peer.cloud,
        cloudBuild: peer.cloudBuild,
        approvedDigests: this.config.trust.approvedDigests(peer.hostname, peer.cloudBuild),
        ...optional('observedDigest', observed?.observedDigest),
        ...optional('outcome', outcomeOf(outcome?.outcome)),
        ...optional('lastRequest', this.projection.lastRequestOf(peer.hostname)),
      };
    });

    return consolePeersSchema.parse({
      version: '1',
      observedAt: now.toISOString(),
      officerKid: this.config.officer.kid,
      peers,
      proposals: [...this.#peerProposals].reverse(),
    });
  }

  /**
   * Record a change to the approved versions of one peer.
   *
   * Only about a peer the pack already names. Adding an organization is not a
   * digest approval — it needs a hostname, a cloud and a pinned root for that
   * cloud, every one of them a fact the officer establishes out of band — and a
   * console that let a reader name a new organization here would be a console
   * whose proposal nobody could sign.
   */
  proposePeerApproval(request: PeerApprovalChangeRequest, now: Date = new Date()): PeerApprovalProposal {
    const peer = this.config.peers.find((candidate) => candidate.organization === request.organization);
    if (peer === undefined) {
      throw new ConsoleRejection(`"${request.organization}" is not a peer this organization's pack approves`);
    }

    const proposal: PeerApprovalProposal = {
      id: randomUUID(),
      requestedBy: request.requestedBy,
      requestedAt: now.toISOString(),
      ...optional('note', request.note),
      organization: request.organization,
      change: request.change,
      cloudBuild: request.cloudBuild,
      digest: request.digest,
      applied: false,
      signatureRequiredBy: this.config.officer.kid,
    };
    this.#peerProposals.push(proposal);
    this.#logger.log(`a ${request.change} of a digest for ${request.organization} was proposed and applied to nothing`);
    return proposal;
  }

  /**
   * Start the session this deployment's study brief asks for.
   *
   * The opening act, which the node already runs at bootstrap: it handshakes each
   * organization the signed brief addresses and, on ADMITTED, sends it the
   * criteria. Nothing here chooses any of that — whom to ask is the brief's, where
   * they are is the pack's, and what may be asked is the boundary's.
   *
   * It runs off the request, like an inbound `CohortCriteria` does, because a
   * handshake per laboratory plus a model call per note is minutes of work and a
   * console must not hold a connection open for it; the console reads what happened
   * off the receipt stream. One act at a time: a second start while one is running
   * is not a second session, and answering it with `already-running` is the honest
   * thing to say rather than driving the same brief twice.
   */
  startSession(now: Date = new Date()): SessionStart {
    if (!this.pharma.hasBrief) {
      return sessionStartSchema.parse({
        accepted: false,
        sessionId: this.config.sessionId,
        asking: [],
        reason: 'no-study-brief',
      });
    }

    const asking = this.pharma.brief.peerOrganizations.map(
      (organization) =>
        this.config.peers.find((peer) => peer.organization === organization)?.displayName ?? organization,
    );

    if (this.driver.acting) {
      return sessionStartSchema.parse({
        accepted: false,
        sessionId: this.config.sessionId,
        asking,
        reason: 'already-running',
      });
    }

    // Started through the driver, which keeps the promise: a session this object
    // held on its own would be abandoned mid-handshake when the Pod goes down,
    // and its last receipts would never reach the signed bundle.
    this.#opening = this.driver.startOpeningAct();
    this.#logger.log(`the console started the opening act at ${now.toISOString()}`);
    return sessionStartSchema.parse({ accepted: true, sessionId: this.config.sessionId, asking });
  }

  /** The act this console started, which is also the one the driver holds. */
  get opening(): Promise<unknown> | null {
    return this.#opening;
  }

  /**
   * The signed set as the officer wrote it, file by file.
   *
   * Read from the directory the node loaded, with the same discipline
   * `SessionBundleService.recordPolicySet` needs: in a deployment the set is a
   * Kubernetes Secret volume, which is a directory of symbolic links into
   * `..data/<timestamp>/`, so entries are resolved with `stat` — which follows a
   * link — and the `..`-prefixed entries Kubernetes lays the volume out with are
   * skipped (SUP-1298).
   *
   * The file text rather than the parsed policies, because the officer's comments
   * are part of what a reviewer reads on that screen, and they are not in the AST.
   * A file that cannot be read is left out and logged: the sentence above it comes
   * from the AST and is still true, and an empty panel is a better answer than a
   * reconstruction.
   */
  async #policySource(): Promise<PolicySourceFile[]> {
    const directory = this.boundary.engine.policySet.directory;
    const files: PolicySourceFile[] = [];
    try {
      for (const name of (await readdir(directory)).sort()) {
        if (name.startsWith('..') || !name.endsWith('.cedar')) continue;
        const path = join(directory, name);
        if (!(await stat(path)).isFile()) continue;
        const text = await readFile(path, 'utf8');
        if (text.trim() !== '') files.push({ file: name, text });
      }
    } catch (cause) {
      this.#logger.warn(`the policy set could not be read for the console: ${messageOf(cause)}`);
    }
    return files;
  }
}

/** The handshake vocabulary, checked rather than cast (`SessionViewService` does the same). */
function outcomeOf(value: string | undefined): 'ADMITTED' | 'DECLINED' | 'BLOCKED' | 'ERROR' | undefined {
  return value === 'ADMITTED' || value === 'DECLINED' || value === 'BLOCKED' || value === 'ERROR' ? value : undefined;
}

/** A field is present or absent, never present and undefined. */
function optional<K extends string, V>(key: K, value: V | null | undefined): Record<K, V> | Record<string, never> {
  return value === null || value === undefined ? {} : ({ [key]: value } as Record<K, V>);
}

function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
