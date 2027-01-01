/**
 * Every user-facing string of the product surface designed in SUP-1309 —
 * the Session Room, the Organization Console, Receipts and Verify.
 *
 * `src/copy/dashboard.ts` stays as it is: it is the copy of the audit board that
 * is still filmed until SUP-1312 swaps the screens. This file is the new one, and
 * the two deliberately do not share strings — a wording decided for the camera is
 * not automatically the wording for a product a person uses.
 *
 * ## The glossary — eight terms, locked (Denis and the CEO, 2026-12-29)
 *
 * | Term | What it names on screen |
 * |---|---|
 * | perimeter | one organization's enclave; the room its agent works in |
 * | boundary | that organization's own rule about what may leave |
 * | channel | the verified connection between two perimeters |
 * | envelope | a typed message, the only thing that can cross a boundary |
 * | four checks | the handshake |
 * | sealed | bytes neither side can read |
 * | passport | the task-bound token an agent acts under |
 * | receipt | one signed record of one step |
 *
 * Nothing goes on screen that is not on that list without the list changing
 * first, and the Videographer (SUP-1310) works from the same eight terms.
 *
 * Two further rules from the same decision:
 * - **"Bolts" is a design metaphor, never copy.** The four checks are called the
 *   four checks wherever a person can read them.
 * - **Business wording**: "confidential hardware" and "cryptographic proof",
 *   never TEE, enclave-the-acronym or attestation, in anything an outsider reads.
 *   Inside the console, where the reader is the organization's own operator,
 *   "enclave" is allowed because it is the word in their own runbook.
 */

export const product = {
  app: {
    name: 'Cohort Agent',
    syntheticBadge: 'Synthetic data',
    syntheticTooltip: 'Every record in this session is synthetic. No patient data is involved.',
  },

  /**
   * One sentence per act, written to be *said*: SUP-1311 narrates the video from
   * these lines, so the header on screen and the voice-over are the same sentence
   * rather than two descriptions of one picture (Denis, 2026-12-29).
   */
  act: {
    opening: {
      lead: 'Two organizations check each other before either one says anything.',
      tail: 'Each verifies the other is running confidential hardware and an approved version.',
    },
    question: {
      lead: 'The clinic’s agent is reading its own records.',
      tail: 'It is looking for the sponsor’s three criteria. Nothing it reads can leave this perimeter.',
    },
    laboratories: {
      lead: 'Three laboratories get the same question.',
      tail: 'Each one’s own boundary decides, and each decision is a receipt.',
    },
    exchange: {
      lead: 'The overlap is counted without either side seeing the other’s list.',
      tail: 'Only the size of the overlap comes out.',
    },
    answer: {
      lead: 'The sponsor gets a range — and nothing else.',
      tail: 'No patient, no identifier, no exact count: the message has no field for one.',
    },
    proof: {
      lead: 'Anyone can check all of it afterwards.',
      tail: 'Every step was signed inside the perimeter that took it.',
    },
    stepLabel: 'Step',
    stepOf: 'of',
  },

  /**
   * What each organization is, in the role it plays. Roles, never brand names:
   * in a ten-second read a role is clearer than an invented company (CEO,
   * 2026-12-29), and the demo is about the shape of the collaboration.
   */
  roles: {
    sponsor: 'Sponsor',
    clinic: 'Holds the records',
    laboratory: 'Laboratory',
  } as Record<string, string>,

  room: {
    perimeterTab: 'Perimeter',
    perimeterTabLive: 'Perimeter · live',
    laboratoryTab: 'Laboratory',
    boundaryLabel: 'Boundary',
    boundaryHint: 'Enforced inside the perimeter, on both sides of every exchange',
    staysInside: 'Stays inside',
    crosses: 'Crosses the boundary',
    neverLeaves: 'never leaves',
    insideOnly: 'inside only',
    timelineTitle: 'What has happened in this session',
    timelineHint: 'Every step is one receipt.',
    /** No receipt has reached this screen, so there is nothing to lay out yet. */
    timelineEmpty: 'No receipts on this screen yet',
    timelineEmptyNote: 'Each step appears here as the node writes its receipt for it.',
    channelIdle: 'no contact',
    channelLive: 'channel open',
    channelDeclined: 'no exchange',
    channelCut: 'stopped',
    elapsed: 'Elapsed',
    running: 'running',
    finished: 'finished',
    detailsAction: 'Details',
    questionAsked: 'The question it asked',
    nothingCrossed: 'Nothing has crossed yet.',
    /**
     * The other half of the pair.
     *
     * "Crosses the boundary" has said `Nothing has crossed yet.` since SUP-1309;
     * "Stays inside" had no such line, so in the opening act it was a heading
     * with nothing under it — a hole where the column beside it had a sentence
     * (SUP-1334, `product-1-opening.png`). The agent has not read anything yet,
     * which is a fact about the session and not an absence of data.
     */
    nothingInside: 'Nothing has been read yet.',
    answerSent: 'What we sent back',
    exchanged: 'What crossed with this peer',
    thisOrganization: 'This organization',
    peerView: 'What this node knows about this peer',
    verifyAction: 'Verify this session',
    receiptsAction: 'Receipts',
    /**
     * What the live Session Room is a session *of*.
     *
     * The node holds no study title — the sponsor's brief stays inside the
     * sponsor's perimeter — so the title names what the application does and the
     * subtitle carries only facts the node served: its session id, how many
     * organizations are in it, and the start time off its own clock.
     */
    /**
     * What an organization is, when nobody has published what it is.
     *
     * A node learns a peer's role only from that peer's own status page; what
     * it always knows is the relation, because the handshake is what told it.
     */
    roleAskedUs: 'They asked us',
    roleWeAsked: 'We asked them',
    sessionTitle: 'Cohort feasibility',
    sessionSubtitle: 'Session {session} · {parties} organizations · opened {time} UTC',
    sessionSubtitleOne: 'Session {session} · one organization · opened {time} UTC',
  },

  agent: {
    /**
     * Before the four checks have finished, the agent has not started.
     *
     * The act has its own line because the mapper's fallback used to be the
     * answered one, so the first frame a person saw said a range had left this
     * perimeter before a single handshake had run (SUP-1312).
     */
    openingTitle: 'Waiting for the four checks',
    openingDetail: 'Nothing has been read, and nothing has left this perimeter.',
    /**
     * The session is past its answer and this node is not the side holding one:
     * a laboratory runs the protocol and is sent no result. What it did is in
     * its receipts, and that is the whole of what this node can say.
     */
    doneTitle: 'Finished',
    doneDetail: 'What this perimeter did is in its receipts.',
    readingTitle: 'Reading its own records',
    readingDetail: 'model calls over a verified confidential endpoint, inside this perimeter',
    askingTitle: 'Asking every laboratory in its pack',
    askingDetail: 'Three separate handshakes, in the order of its own pack.',
    exchangingTitle: 'Counting the overlap',
    exchangingDetail: 'Sealed, in both directions. Neither side sees the other\u2019s list.',
    answeredTitle: 'Answered',
    answeredDetail: 'What left this perimeter was a range, and nothing else.',
    waitingTitle: 'Waiting for an answer',
    waitingDetail: 'It sees nothing of what happens next.',
    concluded: 'What it concluded',
    /**
     * The caveat travels with the sentence, in every state. The receipts carry the
     * hash of each model call and never its text, so this line is node session
     * state and `verify` does not check it (ADR-008).
     */
    conclusionCaveat:
      'Read from the node’s own session state. Receipts carry the hash of each model call, never its text.',
    modelEndpoint: 'Model endpoint',
    modelEndpointNote: 'Verified before the first call',
    recordsService: 'Records service',
    recordsServiceNote: 'Reachable from inside this perimeter only',
    passportTitle: 'Acting under a passport',
    passportNote: 'It can be narrowed further, never widened.',
  },

  /**
   * The four checks, renamed for a person who has never heard of attestation
   * (CEO, 2026-12-29). The old engineering wording stays in `dashboard.ts`, which
   * is what the audit board still shows.
   */
  checks: {
    title: 'Four checks',
    subtitle: 'In order. Any failure stops before a single byte is sent.',
    labels: {
      evidence: 'Fresh proof',
      chain: 'Genuine confidential hardware',
      digest: 'Approved version',
      boundary: 'Both rules agree',
    },
    state: {
      pending: 'not started',
      active: 'checking',
      pass: 'passed',
      fail: 'failed',
      skipped: 'not reached',
    },
    notContacted: 'Not contacted yet',
    willRun: 'These four run before a single byte is sent.',
  },

  /**
   * One sentence per outcome, twelve words at most, because a person reading the
   * frame for ten seconds reads one line per card and no more (CEO, 2026-12-29).
   * Everything longer sits behind `detailsAction`.
   */
  /**
   * One sentence per outcome, twelve words at most, because a person reading a
   * frame for ten seconds reads one line per card and no more (CEO,
   * 2026-12-29). Everything longer sits behind `detailsAction`.
   *
   * They are **templates keyed on the check that stopped the handshake**, not
   * one constant per outcome: a BLOCKED peer that failed the chain check did not
   * fail the version check, and `reasonOf` picks the line from this peer's own
   * steps. `{to}`, `{kMin}` and `{kMax}` come from the counter-proposal and the
   * passport the agent acts under.
   */
  outcome: {
    admitted: {
      label: 'ADMITTED',
      line: 'Proof fresh, version approved, both rules agree. Channel open.',
    },
    declined: {
      label: 'DECLINED',
      /** The single counter-proposal, against the passport's own ceiling. */
      counter: 'Wants groups of {to}+. We allow {kMin}\u2013{kMax}. No overlap.',
      /** Refused at the boundary with no counter-proposal to name. */
      rules: 'Its rules and ours permit no version of this request.',
      engineLabel: 'What the engine said',
    },
    blocked: {
      label: 'BLOCKED',
      /** Keyed by the check that failed; `boundary` cannot BLOCK. */
      evidence: 'Its proof is missing or stale. Nothing was sent.',
      chain: 'Its proof does not chain to a root we pinned.',
      digest: 'Running an unapproved version. Stopped before any data moved.',
      boundary: 'Stopped before any data moved.',
    },
    waiting: { label: 'NOT CONTACTED', line: 'Its own boundary will decide.' },
  },

  /**
   * The session timeline, rendered from span names and their typed attributes.
   *
   * The node serves receipts and this file serves the sentences (CTO,
   * 2026-12-29): no English travels in the node image, and the Videographer
   * works from this one glossary. A span name with no entry here is rendered
   * raw, never guessed at.
   */
  timeline: {
    /** Appended to a template when repeats were folded into one row. */
    timesSuffix: '\u00d7 {count}',
    /** The rail is a window onto the end of a session, and says so. */
    earlier: '{count} earlier receipts',
    handshakeOutcome: {
      ADMITTED: '{peer} was admitted',
      DECLINED: '{peer} declined the request',
      BLOCKED: '{peer} was blocked',
      ERROR: 'A handshake could not finish',
    } as Record<string, string>,
    handshakeOutcomeOne: 'A handshake finished',
    handshakeOutcomeMany: '{count} peers answered',
    messageIn: '{schema} arrived',
    messageOut: '{schema} left this perimeter',
    messageMany: '{count} messages crossed the boundary',
    /** One line per span name this release knows how to say. */
    spans: {
      'policy.loaded': 'The boundary was loaded and checked',
      'handshake.peer.tls': 'The channel to a peer was pinned',
      'handshake.peer.evidence': 'A peer\u2019s proof was fetched and verified',
      'handshake.peer.digest': 'A peer\u2019s version was compared with the approved one',
      'handshake.peer.identity': 'A peer was confirmed to be who it claimed',
      'handshake.policy.evaluate': 'Our own rules evaluated the request',
      'passport.issue': 'A passport was issued',
      'passport.verify': 'A passport chain was checked',
      'psi.run': 'The overlap was counted, sealed on both sides',
      'agent.plan': 'The agent planned what to look for',
      'agent.tool.call': 'The agent read its own records',
      'agent.model.call': 'The agent called the model',
      'agent.conclusion': 'The agent reached a conclusion',
      /**
       * The receipts of the operator console (SUP-1389, ADR-010 §2.3 and §3.8).
       *
       * Every change a person applies is one of these, and each is published
       * under the organization's own ledger as well as in the session it
       * happened during — which is why they get a sentence here like every other
       * span: the rail of a session a boundary changed during has to be able to
       * say so in the same words the Receipts screen does.
       *
       * The span names are ADR-010's, not the issue's shorter spellings: one
       * record covers approving *and* revoking a peer (`peers.applied`), one
       * covers every settings section including the data source
       * (`settings.applied`), and the key rotation is `key.rotated`. A sentence
       * per *outcome* rather than per record would have been three sentences for
       * a span whose attributes say which it was.
       */
      'boundary.applied': 'An officer applied a new boundary, and the node signed it',
      'peers.applied': 'An officer changed who may ask, and the node signed it',
      'settings.applied': 'A setting was changed, and the node signed it',
      'session.started': 'A session was started with signed parameters',
      'session.stopped': 'The session was stopped by an operator',
      'session.closed': 'An agreement was closed and the peer will handshake again',
      'key.rotated': 'The organization\u2019s signing key was rotated',
      'console.initialised': 'The console started from the set and the peers in the signed pack',
      'state.restored': 'The applied state was restored and its chain was checked',
      'set.imported': 'A signed archive of this organization was imported',
      /* The one console receipt whose quote was checked somewhere else, and the
         sentence says so: the enclave cannot re-verify it (ADR-010 §4.4). */
      'root.imported': 'A cloud root pinned with the command-line tool was imported',
    } as Record<string, string>,
    /** What has not happened yet, one line per act still ahead. */
    ahead: {
      opening: 'Two organizations verify each other',
      question: 'The agent reads its own records',
      laboratories: 'Every laboratory gets the same question',
      exchange: 'The overlap is counted, sealed',
      answer: 'The sponsor receives a range',
      proof: 'Anyone can check all of it afterwards',
    } as Record<string, string>,
  },

  sealed: {
    title: 'Sealed exchange',
    subtitle: 'Neither side sees the other’s list.',
    inCommon: 'In common',
    beforeRounding: 'before rounding',
    insideThisPerimeter: 'Known inside this perimeter only',
    selfLabel: 'Our candidates',
    peerLabel: 'Their registry',
    note: 'Both sides blind their identifiers before they travel. Only the size of the overlap comes out.',
    roundLabel: 'Round',
    responderNote: 'The side that asked is the side that learns the size. This laboratory learns nothing.',
  },

  answer: {
    title: 'Patients eligible for the study',
    suppressedTitle: 'Below the agreed minimum',
    bandNote: 'Rounded into a band, as the boundary requires.',
    suppressedNote: 'Fewer than the agreed minimum, so no number was sent at all.',
    notYet: 'No answer yet',
    notYetNote: 'The sponsor learns only whether an answer arrives, and what it is.',
    provenance: 'Where this number comes from',
    verifyPrompt: 'You do not have to take the clinic’s word for it',
    verifyNote: 'Every step is signed inside the perimeter that took it. Verify replays all of them elsewhere.',
  },

  console: {
    title: 'Organization console',
    nav: {
      organization: 'Organization',
      overview: 'Overview',
      boundary: 'Boundary',
      versions: 'Approved versions',
      peers: 'Peers',
      activity: 'Activity',
      sessions: 'Sessions',
      receipts: 'Receipts',
      passports: 'Agent passports',
    },
    deployment: 'This deployment',
    deploymentRunning: 'Running the approved version',
    boundaryTitle: 'What our agent may answer',
    boundaryLede:
      'This is not a setting the application tries to respect. It is the rule the enclave evaluates before anything leaves, on both sides of every exchange.',
    boundaryRefusal: 'A request that does not fit this sentence is declined, and the asker is told which part refused.',
    approvedBy: 'Approved by',
    signatureNote: 'The signature covers the exact text, not its summary.',
    meaningHash: 'Meaning hash',
    meaningHashNote: 'Every peer sees this hash in the handshake. One changed character needs approval again.',
    sourceTitle: 'The rule as the engine sees it',
    /**
     * Whose engine reads this text, which is this node’s (ADR-003 §4, SUP-1457).
     *
     * It said *“Both engines evaluate this text”*. Neither side loads the
     * other’s policy text: each evaluates the same canonical request against its
     * own set, and the hash the two compare at the handshake is the other side’s
     * meaning hash, not its rule.
     */
    sourceNote:
      'The sentence above is this policy. This node’s engine evaluates this text, character for character; the peer’s engine evaluates the same request against its own.',
    activeVersion: 'Active',
    proposeChange: 'Propose a change',
    changeHistory: 'Change history',
    downloadSet: 'Download the signed set',
    /**
     * The headings the two notes below get when the deployment draws them as
     * sentences instead of as actions (SUP-1344).
     *
     * A reason that only lives in a `title` attribute is invisible on a touch
     * device, in a screenshot and in the video, and the button it sits on reads
     * as an ordinary one. Where the action cannot happen here, the console says
     * where it happens and draws no button at all.
     */
    changeTitle: 'How a change is made',
    setTitle: 'Where the signed set is',
    changedTitle: 'What changed in this version',
    changedNote:
      'Running the matching protocol became a decision of its own, so a peer can be allowed to count an overlap without being allowed to receive an aggregate.',
    /**
     * The nouns for the two `forbid` slots of the boundary sentence.
     *
     * The node serves the Cedar context attribute each rule is keyed on —
     * `rawRecords`, `freeText` — because a noun in that document would be English
     * inside the measured node image (`docs/product-surface-contract.md`). This
     * is where it becomes a word, like every other word on that screen.
     */
    slotNouns: {
      raw: 'Raw records',
      'free-text': 'free text',
    } as Record<string, string | undefined>,
    /** What a peer last asked for, out of the proposal this node admitted. */
    lastRequest: '{kind} over {classes}, groups of {minimum}+',
    peersTitle: 'Who may ask, and under which version',
    peerColumns: {
      organization: 'Organization',
      request: 'Its last request',
      version: 'Approved version',
      decision: 'Decision',
    },
    sessionsTitle: 'Sessions',
    sessionsLede: 'One row per collaboration this organization took part in.',
    sessionColumns: {
      session: 'Session',
      participants: 'Who took part',
      result: 'What it produced',
      outcome: 'Admitted · declined · blocked',
      verdict: 'Verdict',
      when: 'When',
    },
    /** What the session itself produced, as distinct from how its handshakes went. */
    sessionEnd: {
      range: 'A range',
      suppressed: 'Suppressed',
      none: 'No answer',
    } as Record<string, string>,
    /** What a session row's link is, for a reader who cannot see the row. */
    openSession: 'Open session',
    sessionsEmpty: 'No sessions yet',
    sessionsEmptyNote: 'A session appears here the moment a peer completes the four checks with this node.',
    /**
     * Why the sentence on this page cannot be edited here.
     *
     * A boundary change is a newly signed policy set the organization's privacy
     * officer produces and the node loads. A console that could edit the sentence
     * would be claiming the authority the signature exists to deny, so the two
     * actions that would write say where the writing happens instead.
     */
    proposeNote:
      'A change is a new policy set, signed by the privacy officer and loaded by the node. It is not an edit made here.',
    downloadNote: 'The signed set is served by the node, with the signature that covers its exact text.',
    /** No signed set is loaded, so there is no sentence and no text to show. */
    boundaryEmpty: 'No boundary loaded',
    boundaryEmptyNote:
      'A node serves nothing before a signed policy set is loaded. Nothing is filled in here in the meantime.',
    /**
     * The boundary as the officer wrote it, when the sentence's own values are
     * not on this screen. The rules are `@summary` annotations of the signed
     * set — the officer's words under the meaning hash, not a summary of ours.
     */
    boundaryRulesTitle: 'The boundary, as the officer wrote it',
    boundaryRulesNote:
      'Each line is a rule of the signed set, under the meaning hash beside it. Every peer sees that hash in the handshake.',
    sourceEmpty: 'The policy text is not on this screen',
    sourceEmptyNote: 'The node serves the signed set itself; the hash below is what every peer checks it by.',
  },

  receipts: {
    title: 'Receipts',
    verdict: {
      verified: 'Verified',
      incomplete: 'Incomplete',
      notVerified: 'Not verified',
      verifiedNote:
        'Every check passed, on a machine that was not part of the session and trusts nothing in it except the pinned roots.',
      incompleteNote: 'A receipt is missing, so a claim could not be checked either way. It is not a failure.',
      notVerifiedNote: 'A check failed. The failing one is named below.',
      checkedAgainst: 'Checked against',
      rerun: 'Run verify again',
      transcript: 'Raw transcript',
      download: 'Download the bundle',
    },
    /**
     * The transcript screen's two forms of the same run (SUP-1339).
     *
     * The screen shows the camera form — the one the CLI prints to a terminal,
     * folded to 24 lines so it fits the frame this shot is filmed in. Every value
     * in full is one action away rather than gone, because a reader who came to
     * copy a digest out of the transcript is the reason `--verbose` exists.
     */
    transcriptForm: {
      everyFinding: 'Every finding',
      everyFindingNote: 'Every check of the run, with every digest, span id and key in full.',
      cameraNote: 'The transcript as the CLI printed it. Every value in full is one click away.',
      /**
       * The report predates the camera form, and the screen says so.
       *
       * The fold is the CLI's and this container cannot apply it, so an older
       * report leaves one honest option: show the long transcript and name it.
       */
      noCameraForm: 'This report was written before verify carried the short form, so this is every finding in full.',
    },
    checksTitle: 'What verify checked',
    checksHint: 'Ten steps, in the order the CLI runs them.',
    /**
     * The checks column with no run behind it.
     *
     * Its own line rather than the banner's: the banner above it already says
     * that verify runs elsewhere and that nothing is shown until it has, and a
     * screen that says one sentence twice reads as a screen that is padding
     * (QA, SUP-1345). What this slot has to add is what will be in it.
     */
    checksNoRunNote: 'The ten steps appear here, each with how it came out.',
    notCheckedTitle: 'Not checked, and the screen says so',
    notCheckedNote:
      'The sentence the clinic’s agent wrote about its own notes. Receipts carry the hash of each model call and never its text, so no third party can check what it said — only that it ran.',
    spansTitle: 'Every receipt in this session',
    /**
     * Where a refusal stopped, in this screen's words, keyed by the bare stage.
     *
     * The row carried the outcome and nothing else until SUP-1363, and `BLOCKED`
     * alone is the one word on this screen that cannot be read: a peer whose
     * evidence could not be fetched and a peer running a version nobody approved
     * are the same five letters, and the reader of a recorded session had no way
     * to tell twenty-one of the first from one of the second.
     *
     * Both spellings of a stage map here — `tls-pin` off the verifier's own span
     * and `attestation.tls-pin` off the node's outcome — because they are the
     * same stage written by the two halves of one handshake. A stage with no
     * phrase here is rendered by its name, for the same reason an unknown span
     * name is: a node that gains a stage must be able to report it before this
     * file has a line for it.
     */
    stages: {
      'pre-check': 'peer not approved to be asked',
      'tls-pin': 'evidence could not be read',
      evidence: 'proof did not chain to a pinned root',
      digest: 'version not approved',
      identity: 'identity did not match the evidence',
      'key-binding': 'signing key not bound to the hardware',
      proof: 'the challenge was not answered',
      'boundary.requester': 'our own boundary refused it',
      'boundary.responder': 'its boundary refused it',
      'boundary.counter-proposal': 'no version of the request both boundaries permit',
    } as Record<string, string | undefined>,
    /**
     * A refusal that was not the last word about this peer (SUP-1363).
     *
     * On the chip rather than in the detail line, which truncates: the fact that
     * makes a run of identical refusals legible is the first thing a narrow
     * column would cut. `{outcome}` is the outcome the run of asks ended in —
     * read off the last receipt of the run and never computed — so five BLOCKED
     * rows above an ADMITTED peer read as the retry they were.
     */
    retried: 'asked again · ended {outcome}',
    /**
     * The same mark where the run ended in `ERROR`.
     *
     * A handshake that could not finish is not a decision (ADR-001 item 5), so
     * the ending is withheld and the fact the row is unreadable without — that
     * this refusal was not the last word — is still said.
     */
    retriedOnly: 'asked again',
    selected: 'Selected receipt',
    selectedNote: 'Written inside the perimeter that took the decision, signed with a key nothing outside it can use.',
    worthTitle: 'What this receipt is worth',
    worthNote: 'An operator with root on the host can delete it, and cannot write a different one.',
    rawAttributes: 'Raw attributes',
    showInSession: 'Show in the session',
    empty: 'No receipts yet',
    emptyNote: 'The first receipt appears when the first check runs.',
    /**
     * What the receipt document says to somebody who cannot see it.
     *
     * The distinction the tile draws is the one the whole proof surface rests
     * on: a node writing a receipt is a claim, and `verify` reading it on a
     * machine that was not part of the session is what makes it a fact. A
     * reader who gets that from the colour of a seal must be able to get it
     * from a name as well.
     */
    document: {
      claimed: 'Receipt, written by the node and not yet checked',
      verified: 'Receipt, checked by verify',
      awaited: 'No receipt for this step yet',
    },
    /**
     * The acts the receipts are grouped under, in the narration's words. The
     * grouping is this frontend's, from the span name of each receipt: the node
     * serves receipts in the order it wrote them and names no act.
     */
    groups: {
      handshake: 'The four checks',
      agent: 'The agent, inside the perimeter',
      sealed: 'The sealed exchange',
      crossed: 'What crossed',
      /**
       * The changes a person applied, which did not exist before SUP-1389.
       *
       * Their own group rather than the last one, because they are the only
       * receipts on this screen a *person* is behind: every other row is
       * something the protocol did. A reader looking for "who changed the rule"
       * should not have to read "everything else this node wrote".
       */
      applied: 'What this organization applied',
      other: 'Everything else this node wrote',
    } as Record<string, string>,
    /**
     * The ten steps `verify` runs, keyed by the CLI's own step id. A step id with
     * no sentence here is rendered by its id, for the same reason a span name
     * with no sentence is rendered raw: a release of the CLI that gains a step
     * must be able to report it before this file has a line for it.
     */
    checks: {
      manifest: 'Every file in the bundle is the one the manifest names',
      evidence: 'Each node’s proof chains to a root pinned before the session',
      identity: 'Each node is the identity its peers observed, not the one it claimed',
      signatures: 'Every receipt is signed by the node that produced it',
      cedar: 'Every boundary decision replays to the same answer',
      passports: 'Each passport chain narrows and never widens',
      messages: 'Every message that crossed carries no record and matches its schema',
      psi: 'The sealed count came out of the protocol it names',
      model: 'The model endpoint was verified before the first call',
      laboratories: 'All three laboratory outcomes are present, each with its reason',
    } as Record<string, string>,
    /**
     * What the bundle under the verdict holds: receipts, nodes, when.
     *
     * Both counts arrive already in words (`plural`), because a session's first
     * seconds and a node's own bundle are both counts of one — "1 receipts",
     * "1 nodes" (Design Engineer, 2026-12-30).
     */
    anchorNote: '{receipts} · {nodes} · session opened {opened} UTC',
    anchorPinned: 'pinned {pinned}, before the session opened',
    anchorUnpinned: 'the anchor this run was given',
    /**
     * No verify has run over this session yet, so there is no verdict to draw.
     *
     * A **picture** of that state, and only that: a story, the design review, a
     * screen with no node behind it. A live deployment says what its own session
     * is doing instead — `claim` below — because "No verify run yet" on a screen
     * whose receipt list is filling up in front of the reader is the one sentence
     * on this surface that is less true than the state it describes (SUP-1355).
     */
    noRun: 'No verify run yet',
    noRunNote: 'Verify runs on a machine that was not part of the session. Nothing is shown here until one has.',
    /**
     * What the verdict area says on a live node with no verdict yet (SUP-1355).
     *
     * Present tense, and every value in it is the node's: the count is the
     * receipt list beside it, and which of the two sentences is shown is whether
     * the node has served an end for this session. Neither claims anything about
     * a verdict, because there is none — the seals on every receipt stay grey,
     * which is the same distinction said in the one place a reader of this screen
     * cannot miss it.
     *
     * The ended sentence names the action rather than an absence: after the
     * session, loading the report a verify run produced elsewhere is a thing the
     * reader can actually do, here, in this browser.
     */
    claim: {
      running: 'Session running · {receipts} written so far',
      runningNote:
        'Verify runs on a machine that was not part of the session, once this one ends. Until a report from one is loaded, every receipt below is a claim and the seals stay grey.',
      ended: 'Session ended · {receipts} written',
      endedNote:
        'Nothing outside the session has checked them yet. Load the report a verify run produced on another machine and this screen becomes its verdict.',
      /**
       * What the header carries while the banner carries the sentence.
       *
       * The same shape `anchorNote` has under a verdict — what is in this bundle,
       * and when the session opened — because that is what the reader needs from a
       * header, and a header repeating the H1 below it leaves them with one fact
       * twice and the bundle's facts nowhere (Design Engineer, 2026-12-30).
       */
      headerNote: '{receipts} · session opened {opened} UTC',
      /** What the grey sheet beside the sentence is, for a reader who cannot see it. */
      document: 'Receipts written by the node and not yet checked',
    },
    /**
     * Loading a `verify --json` report into the browser (SUP-1355).
     *
     * The one action on this screen that happens *here*, and it does not make
     * this deployment the verifier: the run happened on another machine, the
     * report is read in the reader's own browser, and nothing is uploaded, stored
     * on the node or redeployed. What the screen does is check that the report is
     * a verdict over the session in front of it, and refuse it in one line when it
     * is not — the refusal is the whole reason the action is safe to offer, so it
     * is a sentence on the frame and never a console message.
     */
    load: {
      action: 'Load a verify report',
      title: 'Load a verify report',
      note: 'The JSON of cohort-agent verify --json, from the machine that ran it. It is read in this browser: nothing is uploaded, and nothing is redeployed.',
      /**
       * Our own picker, because the one piece of text on this panel we would not
       * otherwise control is browser chrome: a native file input reads
       * "Choose File / No file chosen" in Chrome, "Browse…" in Firefox, and in
       * whatever language the OS is set to — in the middle of a panel that is
       * filmed (Design Engineer, 2026-12-30). The input is still there and still
       * the thing the label names; it is only not what a reader looks at.
       */
      file: 'The report, as a file',
      choose: 'Choose a file',
      noFile: 'No file chosen',
      url: 'Or read it from a URL',
      urlPlaceholder: 'https://…/verify.json',
      submit: 'Load',
      close: 'Close',
      clear: 'Clear the loaded report',
      /** Where the verdict on screen came from, once a reader loaded one. */
      loaded: 'Loaded in this browser from a verify run outside this deployment',
      /** Each refusal is one line, and names both sides of what did not match. */
      notAReport: 'That file is not a verify report: it carries no verdict and no steps.',
      unreadable: 'That URL could not be read in this browser: {reason}',
      otherSession: 'That report is a verdict over session {theirs}. This node is serving {ours}.',
      otherAnchor: 'That report anchored {theirs}, and this session’s receipts were written by {ours}.',
      otherRun: 'That report read a bundle covering {theirs}. This node’s receipts begin at {ours}.',
      noBundle: 'This node publishes no bundle yet, so there is nothing to check a report against.',
    },
    /**
     * Both actions name something that deliberately happens elsewhere, so this
     * screen draws neither as a button and says where instead (SUP-1344). The
     * headings are what the reader was looking for when they looked for the
     * action.
     */
    rerunTitle: 'Where verify runs',
    downloadTitle: 'Where the bundle is',
    rerunNote:
      'Verify runs on a machine that was not part of the session — that is what makes its verdict worth anything. This deployment cannot run it.',
    downloadNote: 'The bundle is served by the node, one file per receipt, under the session it belongs to.',
    /**
     * Where the verdict on this screen came from.
     *
     * The dashboard renders a report it was handed; it does not produce one. A
     * verdict computed by a container that shares a Pod with the node that wrote
     * the receipts would make the sentence above it false.
     */
    ranElsewhere: 'Checked by a verify run outside this deployment',
  },

  state: {
    loading: 'Reading the node…',
    loadingNote: 'The screen stays empty until the node answers. Nothing here is filled in from memory.',
    unreachable: 'Node unreachable',
    unreachableNote: 'Nothing is shown rather than something assumed. The last state is not kept.',
    /**
     * The session ended under an open screen (ADR-010 §1.5).
     *
     * Said for the moment between the stream reporting it and the browser
     * arriving at the sign-in page, so a person who sees it sees a sentence about
     * their session rather than "node unreachable" about a node that is answering
     * perfectly well.
     */
    signedOut: 'Your session has ended',
    signedOutNote: 'Taking you back to the sign-in page. Nothing is shown here without one.',
    /**
     * The node verified the token and the account holds none of the three roles
     * (ADR-010 §1.2), or refused the token outright.
     *
     * Both are said here for the moment before the browser reaches the sign-in
     * page, which is where each gets its own screen and its own next step. What
     * they must not say is "node unreachable": the node answered, and it answered
     * about the person.
     */
    noRole: 'Your account has no role here',
    noRoleNote: 'The node answered, and it has no role for this account. Taking you to the sign-in page.',
    rejected: 'The node rejected that token',
    rejectedNote: 'The node answered and would not accept this session. Taking you to the sign-in page.',
    /**
     * The node will read no key from this provider at all (ADR-010 §6).
     *
     * The one state of the five that is about neither the node nor this person:
     * the provider's own deployment is not the version this organization
     * approved. Said in the same half-second as the others, and for the same
     * reason — the sign-in page is where it gets its screen.
     */
    providerUnattested: 'Your identity provider is not the approved version',
    providerUnattestedNote:
      'The node answered and will accept no token from this provider. Taking you to the sign-in page.',
    retry: 'Try again',
  },
} as const;
