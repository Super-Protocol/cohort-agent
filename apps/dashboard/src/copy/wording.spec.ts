import { describe, expect, it } from 'vitest';

import { operator } from './operator';
import { product } from './product';

/**
 * The sentences this product may not speak, held by a test (SUP-1389).
 *
 * ADR-008 has a "sentences that may not be spoken" list and ADR-010 §2.6 and §6
 * add to it. Every entry is a claim the architecture does not support, and until
 * this release the list was enforced by whoever happened to read the diff.
 *
 * That was tolerable while the product only *reported*: a screen that shows what
 * a node did can overstate it, but the facts underneath are the receipts. The
 * operator console says who authorized what, and the one way to turn this
 * application into a lie is to let a screen say that a human signed something the
 * node signed on their request. A reviewer catches that once. A test catches it
 * every time somebody writes a new sentence at eleven at night.
 *
 * It walks the **values**, not the files: the prose in this directory explains
 * each banned phrase and therefore contains it, which is exactly where it should
 * be.
 */
const BANNED: { pattern: RegExp; why: string }[] = [
  {
    /**
     * Narrow on purpose, and the narrowness is the point.
     *
     * The officer's own key *does* sign two things, out of band: the organization
     * pack and the policy set inside it, which is generation 0 (ADR-010 §3.4).
     * Saying so is not the banned claim — it is the anchor the whole chain hangs
     * from, and a console that could not say it would have nothing to explain
     * generation 0 with. What may never be said is that an officer signed a set
     * **this console applied**, because the node signed that one, in the
     * perimeter, on their authorized request.
     *
     * So `the set the officer signed` passes and `signed by the officer` does
     * not: the first names a document, the second names an act of signing on
     * this surface.
     */
    pattern: /signed by (the )?officer|officer[’']s signature|officer signed (the boundary|this)/i,
    why: 'ADR-010 §2.6: the node signs, inside the perimeter, on an officer’s authorized request',
  },
  {
    pattern: /hardware[- ]verified|attested officer|cryptographically proven officer/i,
    why: 'ADR-010 §2.4: the identity provider attests the person; hardware attests the deployment',
  },
  {
    pattern: /console is attested|attested console/i,
    why: 'ADR-010 §6: the deployment is attested; the console is a screen on it',
  },
  {
    /**
     * The imperative form of the same claim, and the one a reader meets last.
     *
     * `Apply and sign` / `Revoke and sign` tell the officer that pressing the
     * button is them signing. It is not: the node signs, inside the perimeter,
     * on their authorized request. The button says what they do and the line
     * under it says who signs (`SigningNote`).
     */
    pattern: /\b(apply|revoke|rotate|stop|import|approve) and sign\b/i,
    why: 'ADR-010 §2.6: the officer applies; the node signs, on their authorized request',
  },
  {
    pattern: /about to sign/i,
    why: 'ADR-010 §2.6: a person is about to apply something; the node is what signs it',
  },
  {
    pattern: /\bimmediately\b/i,
    why: 'ADR-010 §4.1: a changed set reaches a peer at its next handshake, and no earlier',
  },
  {
    pattern: /zero bytes(?! of data)/i,
    why: 'ADR-008: "zero bytes" is only ever said with "of data"',
  },
  {
    pattern: /hardware[- ]attested model|model is attested like/i,
    why: 'ADR-008: the model endpoint is verified because the node called it, which is a different claim',
  },
  {
    pattern: /\bSPIRE\b|implements WIMSE/i,
    why: 'ADR-008: neither is what this product does',
  },
  {
    pattern: /not even their sizes/i,
    why: 'ADR-008: a PSI run reveals a cardinality, so the sizes are not secret',
  },
  {
    pattern: /independently verified(?!.*collateral)/i,
    why: 'ADR-008: only ever with "with the collateral cached at pin time"',
  },
  {
    /**
     * The claim the peers screen exists to keep honest (ADR-010 §4.4, SUP-1419).
     *
     * The quote verifier is BUSL-1.1 code confined to `apps/verify`, so the
     * enclave cannot re-verify a root's embedded TEE quote and never says it
     * did. Saying the **command-line tool** verified it is the whole point of the
     * sentence and is not banned — what is banned is putting this node, this
     * console or the enclave in the subject position of that verb.
     */
    pattern: /quote (was )?verified by (this|the) (node|console|enclave|deployment)/i,
    why: 'ADR-010 §4.4: the quote is verified by the command-line tool at pin time, not by this enclave',
  },
  {
    /** The same claim in the other direction: a console that could pin a root. */
    pattern: /(this|the) console (can |may |will )?pins?\b|pin a (cloud )?root (here|from here|in this console)/i,
    why: 'ADR-010 item 6: pinning a cloud root is a command-line step, outside this console',
  },
  {
    /**
     * The claim three strings made about whose engine reads this policy text
     * (SUP-1457).
     *
     * ADR-003 §4 is dual evaluation of one *request*: the requester evaluates
     * the canonical request against its own set before sending, the responder
     * evaluates the same request against its own on receipt, and ADMITTED needs
     * Permit on both sides. Neither engine loads the other side's policy text —
     * what crosses is the meaning hash, which the two compare at the handshake.
     * So a pane that says both engines evaluate *this rule* has the peer running
     * the Clinic's boundary inside Laboratory A's perimeter.
     *
     * Narrow on the verb, because the outcome claim is the true one and the
     * product says it in several places: `Both rules agree` is the fourth check,
     * and `no version of the request both boundaries permit` is a refusal. Both
     * are about two verdicts on one request and stay.
     */
    pattern: /both (engines|enclaves)\s+(\w+\s+){0,2}evaluat|evaluated (in|by) both\b/i,
    why: 'ADR-003 §4: each side evaluates the same request against its own set; neither engine loads the other’s text',
  },
];

/** Every string value in a copy tree, with the path it sits at. */
function strings(value: unknown, path = ''): { path: string; text: string }[] {
  if (typeof value === 'string') return [{ path, text: value }];
  if (value === null || typeof value !== 'object') return [];
  return Object.entries(value as Record<string, unknown>).flatMap(([key, child]) =>
    strings(child, path === '' ? key : `${path}.${key}`),
  );
}

describe.each([
  ['operator', operator],
  ['product', product],
])('%s copy says nothing the architecture does not support', (name, tree) => {
  const all = strings(tree, name);

  it('has something to check', () => {
    // A rename that emptied this list would make every assertion below pass.
    expect(all.length).toBeGreaterThan(40);
  });

  it.each(BANNED)('never says $pattern — $why', ({ pattern }) => {
    const offenders = all.filter((entry) => pattern.test(entry.text)).map((entry) => `${entry.path}: ${entry.text}`);
    expect(offenders).toEqual([]);
  });
});

/**
 * The three sentences ADR-010 §2.6 fixes are the ones that have to be *there*.
 *
 * A banned-phrase list stops the screen saying the wrong thing; it does not make
 * it say the right one. These three are the wording the record chose, so a
 * paraphrase that drifted back towards "the officer signed it" would pass every
 * assertion above.
 */
describe('the wording ADR-010 §2.6 fixes', () => {
  it('says who applied it and who signed it, in that order', () => {
    expect(operator.boundary.appliedBy).toBe('Applied by {who} · signed by the node');
  });

  it('names the issuer as what authorized it', () => {
    expect(operator.boundary.authorizedThrough).toBe('Authorized through {issuer}');
  });

  it('names the change by its receipt', () => {
    expect(operator.boundary.done.receipt).toContain('receipt {span}');
  });

  it('says a peer compares the hash at its next handshake', () => {
    expect(operator.boundary.review.peersNote).toContain('next handshake');
  });

  /**
   * The buttons, and the line that carries the half they cannot.
   *
   * A banned-phrase list stops `Apply and sign` coming back; it does not make
   * the screen say who signs. These two assertions are the positive half.
   */
  it('gives the apply its own note about who signs', () => {
    expect(operator.boundary.review.apply).toBe('Apply');
    expect(operator.boundary.review.applyNote).toBe('Your node signs and records it.');
  });

  it('gives every two-step confirmation the same note', () => {
    for (const note of [
      operator.peers.revokeConfirmNote,
      operator.sessions.stopConfirmNote,
      operator.organization.rotateConfirmNote,
    ]) {
      expect(note).toMatch(/^Your node signs/);
    }
  });
});

/**
 * The door's own promise about what it does not hide (SUP-1418).
 *
 * The sentence under **What stays public** is the one sentence of this product a
 * reader meets before they have any reason to trust it, and it used to be wrong
 * twice over: it offered "the proofs, the receipts and verify" as needing no
 * sign-in, when every page of this console — `/receipts`, `/sessions`, `/verify`
 * — is behind the door, `viewer` included. The proofs are real and they are
 * public; they are served by the node, on the node's own hostname.
 *
 * So the copy has to do two things a banned-phrase list cannot check: name the
 * hostname, and not claim anything about this one.
 */
describe('what the sign-in page says is public', () => {
  const door = operator.signIn;

  it('says the proofs are not on this hostname, and that the node publishes them', () => {
    expect(door.publicNote).toContain('not on this hostname');
    expect(door.publicNote).toContain('the node publishes them on its own');
  });

  it('does not offer a page of this console as the thing that needs no sign-in', () => {
    expect(door.publicNote).not.toMatch(/\bverify\b/i);
    expect(door.publicNote).not.toMatch(/below|on this page|this console is public/i);
  });

  it('says the console is shut to reading too, and not only to writing', () => {
    // "Everything that changes something is behind this door" was the old half
    // of the claim, and it read as an invitation to come and read the rest.
    expect(door.publicNote).toContain('reading included');
  });

  it('names the hostname under the button rather than leaving it to be guessed', () => {
    expect(door.publicActionNote).toContain('{hostname}');
    expect(door.publicAction).not.toMatch(/\{hostname\}/);
  });
});

/**
 * What the Settings screen says about the identity provider's own deployment
 * (ADR-010 §6, SUP-1422).
 *
 * This sentence was the defect. It said "a replaced one is refused the way a
 * replaced peer is" while the node read the pinned digest and stamped it onto
 * every change receipt without checking anything — so a Keycloak replaced by one
 * serving the same issuer was accepted, and its changes were receipted with the
 * digest of the provider that was gone.
 *
 * The check is built now, and the sentence stays. What these assertions hold is
 * the two halves that make it checkable rather than a promise: **when** the node
 * looks, and **which** digest a receipt then carries. A rewrite that dropped
 * either would be back to a screen describing a comparison a reader cannot place.
 */
describe('the identity provider’s own version, as the Settings screen states it', () => {
  const note = operator.organization.idpEvidenceNote;

  it('says the node checks the proof before it reads a key, and on every later read', () => {
    expect(note).toContain('before it reads a key');
    expect(note).toContain('every time it reads its keys again');
  });

  it('keeps the claim the check now supports', () => {
    expect(note).toContain('refused the way a replaced peer is');
  });

  it('says the receipt carries the version the node saw, not the one it was told', () => {
    expect(note).toContain('the version the node saw, not the version it was told');
  });

  /**
   * And the other branch, unchanged: an organization that pinned nothing is told
   * so, and told what `verify` will print about every change it authorizes.
   */
  it('still says an unpinned provider is the one claim on the screen that is not proven', () => {
    expect(operator.organization.idpUnpinnedNote).toContain('identity provider: not attested');
    expect(operator.organization.idpUnpinnedNote).toContain('not proven');
  });

  /**
   * The screen in front of the door for the same fact. It has to say, in its
   * first line, that this is not about the person's token — otherwise the
   * reader's next move is to go and get another one.
   */
  it('gives the refusal a sign-in screen that does not blame the person’s token', () => {
    const screen = operator.signIn.errors.providerUnattested;
    expect(screen.title).toContain('not the version this organization approved');
    expect(screen.note).toContain('yours included');
    expect(screen.note).not.toMatch(/did not answer|unreachable/i);
  });
});

/**
 * The standards table's own promise, which is about **this** release (SUP-1387).
 *
 * The lede is the sentence that says the table makes no claims, so it is the one
 * sentence on the page that may not. It used to read *"Each links to where that
 * standard does its work"* — true of the approved frame, where the fixture linked
 * all eight rows, and false of the page that ships, where four rows draw a dash
 * because this console has no screen for them yet (Design Engineer, 2026-12-31;
 * wording decided by the CTO).
 *
 * Pinned verbatim rather than by a pattern: it is a decided sentence, and the
 * next person to shorten it would reach for exactly the claim it replaced.
 */
describe('the standards table does not promise a link it does not draw', () => {
  it('keeps the sentence the CTO decided, verbatim', () => {
    expect(operator.overview.standardsLede).toBe(
      'Every row is a fact this node serves about itself, not a claim of this screen. ' +
        'Where this release already has the screen a standard acts on, the row links to it.',
    );
  });

  it('says nothing about every row linking somewhere', () => {
    expect(operator.overview.standardsLede).not.toMatch(/each links|every row links|all of them link/i);
  });
});

/**
 * The Data sources lede, which is read against the tool list two lines below it
 * (SUP-1423).
 *
 * It said *"The agent never reads a record. It asks this source for a count or a
 * range over a class of attributes"*, and the card underneath draws the records
 * server's own tool names: `search_notes`, `read_note`, `list_cohort_candidates`,
 * `list_datasets`. There is no count tool and no range tool — the agent reads
 * notes through this server and derives the count itself, and it is the egress
 * gateway (ADR-004 §3) that rounds what leaves into a bucketed range. The one
 * screen that prints the tool names is the one screen where that sentence could
 * be checked against them, and it failed.
 *
 * The negative assertions are the guard that matters: the tool names are the
 * server's and are not this file's to soften, so the only thing that can drift
 * back is the sentence above them.
 */
describe('the Data sources lede does not contradict the tools the card lists', () => {
  /**
   * The qualifier is the whole claim: *reads no record from disk* is true of the
   * `node` container and *never reads a record* is not, so the pattern bans the
   * unqualified form and leaves the qualified one alone.
   */
  it('does not claim the agent never reads a record', () => {
    expect(operator.sources.lede).not.toMatch(/never reads? a record|reads no record(?! from disk)/i);
  });

  it('does not claim this source answers with a count or a range', () => {
    expect(operator.sources.lede).not.toMatch(/\b(count|counts|range|ranges)\b/i);
  });

  it('says how the agent reads instead, and what crosses the boundary', () => {
    expect(operator.sources.lede).toContain('records server');
    expect(operator.sources.lede).toContain('perimeter');
    expect(operator.sources.lede).toContain('envelope');
  });
});

/**
 * The settings screens' own refusals, which have to read as **states** and not as
 * errors (ADR-010 appendix, SUP-1405).
 *
 * Four typed refusals come back from one apply and each has a next step on it.
 * The failure this guards against is the one a reviewer catches once: a screen
 * that turns a 422 into "something went wrong", which costs an operator the one
 * sentence that tells them to go and ask their officer.
 */
describe('the four refusals a settings apply can come back as', () => {
  const settings = operator.settings;

  it('reads a 422 as a declaration the officer has not made, not as a fault', () => {
    expect(settings.uncheckableTitle).toBe('Your officer has not declared this');
    expect(settings.uncheckableNote).toContain('Nothing was applied');
    // The field has a label, because "which part of this" is the whole difference
    // between a message somebody can act on and a parser error on a screen.
    expect(settings.uncheckableField).toBe('The field');
  });

  it('reads a 409 as the shared counter having moved, and offers the re-read', () => {
    expect(settings.staleTitle).toContain('earlier generation');
    expect(settings.staleNote).toContain('Nothing of yours was applied');
    // The counter is the whole organization's: the boundary moves it too (§3.3).
    expect(settings.staleNote).toContain('boundary');
    expect(settings.staleAction).toBe('Read what is in force');
  });

  it('reads a 403 as the node accepting the person and refusing the act', () => {
    expect(settings.forbiddenNote).toContain('accepted your sign-in');
    expect(settings.forbiddenNote).toContain('{required}');
    expect(settings.forbiddenNote).toContain('{role}');
  });

  it('reads a lost answer as something to read back rather than as nothing happening', () => {
    expect(settings.failedNote).toContain('may have landed');
    expect(settings.failedNote).toContain('before it answers');
  });

  /**
   * The refusal this list nearly swallowed (CTO review of PR #110).
   *
   * A 403 `stale-auth` *is* an answer: the node refused, nothing was applied and
   * nothing could have landed. Drawing it with `failedNote` said the opposite of
   * both halves and offered the wrong next step, so it has its own state — and
   * these three assertions are what stop it being folded back in.
   */
  it('reads a 403 stale-auth as an answer the node gave, not as one that was lost', () => {
    expect(settings.staleAuthNote).toContain('applied nothing');
    expect(settings.staleAuthNote).toContain('ten minutes');
    expect(settings.staleAuthNote).not.toContain('may have landed');
    expect(settings.staleAuthNote).not.toContain('did not answer');
  });

  it('offers the step-up for it, and not a re-read', () => {
    expect(settings.staleAuthAction).toBe(operator.session.stepUpAction);
    expect(settings.staleAuthAction).not.toBe(settings.staleAction);
  });

  it('keeps the four refusals four different sentences', () => {
    const titles = [
      settings.staleTitle,
      settings.staleAuthTitle,
      settings.uncheckableTitle,
      settings.forbiddenTitle,
      settings.failedTitle,
    ];
    expect(new Set(titles).size).toBe(titles.length);
  });

  it('says which role a section needs without naming one the node did not', () => {
    expect(settings.role).toContain('{required}');
    expect(settings.role).toContain('{role}');
    // A section nobody may change has no role in its sentence at all.
    expect(settings.notEditable).not.toMatch(/officer|operator|viewer/i);
  });

  it('names an applied change by its receipt, in the words the boundary uses', () => {
    expect(settings.receipt).toBe(operator.boundary.done.receipt);
    expect(settings.receiptNote).toContain('keeps it across restarts');
    expect(settings.receiptNote).toContain('outlives every restart');
  });

  it('says the node signs the change and never that the officer did', () => {
    expect(settings.applyNote).toBe('Your node signs and records it.');
    expect(settings.signingNote).toContain('never leaves it');
  });
});

/**
 * The three things the organization screen **reports** and does not decide, each
 * of which has to say so (ADR-010 §5.4, §5.5, Q20).
 */
describe('what the organization screen reports rather than decides', () => {
  it('calls the officers list what it is, and grants nothing by it', () => {
    expect(operator.organization.officersNote).toContain('grants nothing');
    expect(operator.organization.officersNote).toContain('role claim');
  });

  it('keeps the approvals row rather than leaving four-eyes off the screen (Q20)', () => {
    expect(operator.organization.approvalsOff).toBe('One officer');
    expect(operator.organization.approvalsNote).toContain('not built in this release');
    expect(operator.organization.approvalsFixed).toContain('at any role');
  });

  it('says what a key rotation does and does not invalidate, in two sentences', () => {
    expect(operator.organization.rotateKeeps).toContain('keeps verifying');
    expect(operator.organization.rotateKeeps).toContain('nothing is re-signed');
    expect(operator.organization.rotateChanges).toContain('new key id');
  });

  /**
   * The badge the node serves nothing behind.
   *
   * The approved frame drew `Set` / `Not set` for the model credential;
   * `modelEndpointSettingsSchema` deliberately carries no field for it, so the
   * copy says the console cannot tell rather than implying it can.
   */
  it('does not claim to know whether a model credential is set', () => {
    expect(operator.sessions.apiKeyNote).toContain('cannot tell you whether one is set');
    expect(operator.sessions).not.toHaveProperty('apiKeySet');
    expect(operator.sessions).not.toHaveProperty('apiKeyUnset');
  });
});

/**
 * The peers screen's own two claims, which are the ones the product is most
 * tempted to overstate (ADR-010 §4.4, SUP-1419).
 *
 * A console that decides whom to trust has exactly two sentences it must not get
 * wrong: *what an inspection answered*, and *who verified the root*. Both are
 * easy to round up — four checks with two of them grey look like a screen that
 * failed to finish, and a root arriving as a file looks like a root this enclave
 * checked. The first cost the design a review item; the second is a claim no part
 * of this system can support.
 */
describe('what the peers screen may and may not claim', () => {
  const peers = operator.peers;

  it('says the two checks an inspection cannot answer are not yet, and never passed', () => {
    expect(peers.decidedByYou).toBe('Your decision');
    expect(peers.decidedLater).toBe('At handshake');
    expect(peers.decidedLaterNote).toContain('Neither is drawn as passed');
    expect(peers.decidedLaterNote).toContain('between the two enclaves at the handshake');
  });

  it('says where a root is pinned, and that it is not here', () => {
    expect(peers.rootMissingNote).toContain('cannot pin a cloud root');
    expect(peers.rootMissingNote).toContain('command-line tool');
  });

  /**
   * The line under the import, which is the positive half of the banned claim.
   *
   * The node checks the document's shape, the fingerprint against the certificate
   * in it and the pin-time verdict, and it cannot re-verify the quote — which is
   * why the receipt records `quote.verified_by: cli`. A note that merely said
   * "the node checks it" would pass every banned pattern and still let a reader
   * take the import for an attestation.
   */
  it('names who verified the quote, and says this enclave did not', () => {
    expect(peers.importVerifiedBy).toContain('command-line tool');
    expect(peers.importVerifiedBy).toContain('not by this enclave');
    expect(peers.importNote).toContain('cannot re-verify the quote');
  });

  it('never claims the document it imports carries a signature this node checks', () => {
    // `policy pin-root` writes a plain document; there is no signature over it,
    // and the earlier draft of this copy said the node verified one.
    for (const text of [peers.importNote, peers.importVerifiedBy, peers.importSummary]) {
      expect(text).not.toMatch(/signature|signed document|the officer signed/i);
    }
  });

  it('keeps a revoked peer a peer, and says what its next handshake meets', () => {
    expect(peers.notApproved).toBe('Not approved');
    expect(peers.notApprovedNote).toContain('third check');
    expect(peers.notApprovedNote).not.toMatch(/\berror\b/i);
  });

  it('says a revoke closes what was agreed, counted, before it says what it means', () => {
    expect(peers.revokeCloses).toContain('{agreements}');
    expect(peers.revokeCloses).toContain('{sessions}');
    expect(peers.revokeClosesNothing).not.toMatch(/0 /);
  });

  /* Append-only is the one property the history table is for: a row that
     disappeared when somebody undid a change would be a history that cannot be
     audited. */
  it('says the change history is append-only', () => {
    expect(peers.historyNote).toContain('Append-only');
    expect(peers.historyNote).toContain('new receipt');
  });
});

/**
 * Whose engine evaluates the text on screen, which is one engine (ADR-003 §4,
 * SUP-1457).
 *
 * The banned pattern above stops *“both engines evaluate this rule”* coming
 * back; it does not make the three surfaces say what does happen. These are the
 * positive half, and each one has to carry two facts a shortened rewrite would
 * drop: that the engine reading this text is **this node's**, and that the peer
 * evaluates **the same request** against **its own** set.
 */
describe('whose engine evaluates the policy text on screen', () => {
  it('names one engine in the Cedar pane heading, and the peer’s own rule in the note under it', () => {
    const review = operator.boundary.review;
    expect(review.cedar).toBe('The rule this node’s engine evaluates');
    // The heading alone would leave a reader to guess what the other side runs,
    // and guessing it wrong is the defect this pair replaced.
    expect(review.cedarNote).toContain('the same request against its own rule');
    expect(review.cedarNote).toContain('never loads this text');
  });

  it('says the standard is the language each side evaluates the same request in', () => {
    expect(operator.standards.cedar.what).toBe(
      'Cedar — the policy language each side’s engine evaluates the same request in',
    );
  });

  it('keeps the Session Room note on this node’s engine and names the peer’s own set', () => {
    const note = product.console.sourceNote;
    // "character for character" is the claim worth keeping: the signature covers
    // this exact text. What it may not say is that two engines read it.
    expect(note).toContain('This node’s engine evaluates this text, character for character');
    expect(note).toContain('the peer’s engine evaluates the same request against its own');
  });
});
