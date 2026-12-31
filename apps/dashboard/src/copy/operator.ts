/**
 * Every user-facing string of the **operator console** — the product the console
 * becomes once a person signs in and can change something (SUP-1377, stage 1 of
 * SUP-1375).
 *
 * ## Why a third copy file
 *
 * `dashboard.ts` is the audit board, `product.ts` is the product surface of
 * SUP-1309 — the Session Room, the read-only console, Receipts and Verify. Those
 * strings are filmed and the glossary over them is locked. This file is the
 * surface that did not exist before: a sign-in, a boundary a person edits, an
 * apply that signs, peers added by hand, sessions started with parameters, and
 * the organization's own settings.
 *
 * Keeping it separate is deliberate while the concept is under review: the whole
 * of what is new is one file a reader can read end to end, and reverting it
 * reverts the concept without touching a filmed string.
 *
 * ## The rules it inherits, unchanged
 *
 * - **The eight terms are still the glossary** — perimeter, boundary, channel,
 *   envelope, four checks, sealed, passport, receipt. Four words are added here
 *   and they name things that are new rather than renaming things that are not:
 *   *sign in*, *role*, *version*, *draft*.
 * - **Nothing on screen the node did not sign or record.** The hardest line in
 *   this file is `boundary.draftTitle`: a draft is not signed and not recorded,
 *   and the screen says so in the heading rather than implying it by styling.
 * - **An action this deployment cannot perform is not drawn as a button**
 *   (SUP-1344). Every role note below is the sentence that stands where the
 *   control would have been for the role that does not have it.
 * - **Business wording outside, runbook wording inside.** The reader of this
 *   surface is the organization's own operator, so "enclave" and "token" are
 *   allowed here the way they are in their runbook; "perimeter" stays the word
 *   for the room their agent works in.
 *
 * `{braced}` values are substituted by the component that renders the string.
 */

export const operator = {
  /**
   * The one screen in front of the sign-in.
   *
   * It says what the console is for before asking for an identity, because a
   * person who arrives at a login with no idea what is behind it is a person who
   * is about to type a password into a page they cannot place.
   */
  signIn: {
    eyebrow: 'Organization console',
    title: 'Sign in to {organization}',
    lede: 'This is where your organization sets what its agent may answer, who may ask it, and what it answers from. Every change is signed inside the perimeter and recorded as a receipt.',
    action: 'Sign in with {provider}',
    actionNote: 'Your password never reaches this node. It checks the token {provider} issues you.',
    signing: 'Taking you to {provider}',
    signingNote: 'Finish signing in there. This page is waiting for {provider} to send you back.',
    /** What a person may still do without an identity. */
    publicTitle: 'What stays public',
    publicNote:
      'The proofs, the receipts and verify need no sign-in: anybody can check a session this organization took part in. Everything that changes something is behind this door.',
    publicAction: 'Verify a session without signing in',
    /**
     * The step-up: an officer write needs an `auth_time` inside ten minutes, so
     * the dashboard re-authenticates with `prompt=login` when the sign-in is
     * older (ADR-010 §6, stolen-token row). It is the same door, asked again,
     * and the heading says which change is waiting behind it.
     */
    stepUp: {
      title: 'Confirm it is you',
      note: 'Applying a change needs a sign-in no older than ten minutes. This is the same identity provider, asked again; the draft is kept.',
      action: 'Confirm with {provider}',
    },
    errors: {
      noRole: {
        title: 'Your account has no role here',
        note: '{provider} signed you in, but this organization’s console has no role for your account. A privacy officer grants officer, operator or viewer in {provider}, and this page works the moment they do.',
        action: 'Try again',
      },
      unreachable: {
        title: '{provider} did not answer',
        note: 'The node could not reach the identity provider, so it cannot check anybody’s token and will not let anybody in. Nothing is wrong with the organization’s own data, and the public pages below still work.',
        action: 'Try again',
      },
      rejected: {
        title: 'The node rejected that token',
        note: 'The token came back from {provider} but did not pass the node’s own checks — issuer, audience, signature or expiry. Signing in again gets a fresh one; if it fails twice, the deployment’s issuer settings and {provider} disagree.',
        action: 'Sign in again',
      },
    },
  },

  /** While the node is answering. Never a spinner alone: it says what it waits for. */
  loading: {
    boundary: 'Reading the boundary this node is running',
    facts: 'Asking the node what it is running',
    peers: 'Reading the approvals this node is running',
    note: 'The console holds no copy of any of this. Every value on these screens comes from the node.',
  },

  /**
   * The words every "you are about to change something" panel shares.
   *
   * ADR-010 §2.6 is explicit and the CEO's review of the concept caught where
   * the frames broke it: **the officer applies, the node signs.** A button
   * addressed to a person that says "and sign" makes that person the signer, so
   * the button is `Apply` and the line under it says who does the signing.
   *
   * The consequence comes first, with the node's own numbers. Applying does not
   * merely change a sentence: it closes every agreement made under the old one
   * and stops every run under those (§4.2). That was third and grey on the
   * concept frames; the CEO put it first, and it is first.
   */
  apply: {
    signsIt: 'Your node signs and records it',
    reason: 'Why you are changing it',
    reasonPlaceholder: 'The sentence the next reader of the history will see',
    receipt: 'Public receipt: hashes only — no name, no email. Your name stays in this organization’s history.',
    details: 'Details',
    detailsBody:
      'The receipt carries your account as a hash, the hash of the token this request came with, its id, whether a second factor was used, and both meaning hashes. The token itself is never published; this organization keeps it for its own auditor.',
    recordedAs: 'Recorded as',
    /** `{agreements}` and `{sessions}` are counted words, not numbers. */
    openAgreements: { none: 'no open agreement', one: '1 open agreement', many: '{n} open agreements' },
    runningSessions: { none: 'no run in flight', one: '1 running session', many: '{n} running sessions' },
  },

  /** The three roles, and the one sentence each of them is. */
  roles: {
    officer: { label: 'Privacy officer', may: 'Changes the boundary, approvals and organization settings.' },
    operator: { label: 'Operator', may: 'Runs sessions and manages data sources.' },
    viewer: { label: 'Viewer', may: 'Reads everything behind this sign-in. Changes nothing.' },
  },

  /** The header every signed-in screen carries, the Session Room included. */
  header: {
    signedInAs: 'Signed in as',
    via: 'via {provider}',
    signOut: 'Sign out',
    roleNote: 'Your role decides which controls this console draws at all.',
  },

  nav: {
    organization: 'Organization',
    overview: 'Overview',
    boundary: 'Boundary',
    versions: 'Change history',
    peers: 'Peers',
    sources: 'Data sources',
    settings: 'Settings',
    activity: 'Activity',
    sessions: 'Sessions',
    receipts: 'Receipts',
    passports: 'Agent passports',
  },

  /**
   * The standards the product is built on, where a person meets them.
   *
   * Two rules, and they are the CTO's (2026-12-31): **one canonical place and
   * contextual chips, nothing more**, and **never in a headline**. A chip names
   * the standard the element beside it is an instance of — `Cedar` on the rule
   * both engines evaluate, `IETF RATS` on the four checks — and says nothing
   * else; the Overview table is where a reader finds out what any of them means
   * and what version of it this node is running.
   *
   * The names are the standards' own. `label` is all a chip ever shows.
   */
  standards: {
    title: 'Standards in this node',
    lede: 'Every row is a fact this node serves about itself, not a claim of this screen. Each links to where that standard does its work.',
    columns: {
      standard: 'Standard',
      does: 'What it does here',
      fact: 'In this node',
      where: 'Where it acts',
    },
    /** What is shown where the node has no fact to give. Never a default. */
    unavailable: 'Not in this deployment',
    unavailableNote: 'The node serves no fact for it, so this screen shows none.',
    labels: {
      mcp: 'MCP',
      a2a: 'A2A',
      spiffe: 'SPIFFE',
      oauth21: 'OAuth 2.1',
      cedar: 'Cedar',
      guardrails: 'NeMo Guardrails',
      rats: 'IETF RATS',
      otel: 'OpenTelemetry',
    } as Record<string, string | undefined>,
    does: {
      mcp: 'How the agent asks the records server for a count, inside the perimeter.',
      a2a: 'The typed messages two agents exchange, and nothing else crosses a boundary.',
      spiffe: 'The identity this deployment holds, bound to its own hardware proof.',
      oauth21: 'The scoped, task-bound token an agent acts under, and the token you signed in with.',
      cedar: 'The boundary, as the rule both engines evaluate before anything leaves.',
      guardrails: 'The input and output rails the model call runs under, inside the perimeter.',
      rats: 'The hardware proof a peer checks before a channel exists.',
      otel: 'The spans every step is recorded as, and the signatures over them.',
    } as Record<string, string | undefined>,
  },

  /** The page a person lands on. */
  overview: {
    title: 'This deployment',
    lede: 'What this node is running, under which rule, and who may ask it anything.',
    boundaryVersion: 'Boundary in force',
    peers: 'Peers approved',
    sessions: 'Sessions recorded',
    evidence: 'Evidence digest',
  },

  /**
   * Editing the boundary — the flow this release exists for.
   *
   * Three states and they are not interchangeable: the **applied** sentence
   * (what the node is running and signed), the **draft** (what this person has
   * typed and nobody has signed), and the **review** (what the node compiled out
   * of the draft, with the hash it would have). The screen never lets the three
   * look alike.
   */
  boundary: {
    title: 'What our agent may answer',
    /**
     * The CEO's own line (2026-12-31). It says the same thing the first one did
     * and says it to somebody who has never read an ADR, and it uses the
     * business words the brief fixes: *confidential hardware*, never TEE.
     */
    lede: 'This isn’t a preference the application tries to honour. It’s the rule confidential hardware enforces before anything leaves — on both sides of every exchange.',
    edit: 'Change the sentence',
    editNoteViewer: 'Changing the boundary is the privacy officer’s. You are signed in as a viewer.',
    editNoteOperator: 'Changing the boundary is the privacy officer’s. You are signed in as an operator.',
    /** The applied version, as the badge beside the sentence. */
    /**
     * The chip in the page header, which names the state of **what is on this
     * page** rather than the state of the deployment (CTO review, 2026-12-31).
     *
     * It read `Applied`, in green, on a page whose sentence block said *Draft —
     * not signed, not recorded*: two states on one screen, one of them untrue
     * for the thing the reader was editing. "Running the approved version" in
     * the nav is where the deployment's own state belongs, and it is still
     * there.
     */
    stage: {
      applied: 'Applied',
      /**
       * What the chip says while something *else* is on the page.
       *
       * Not `Draft` — the block under it already says that, in its own heading.
       * The thing a reader cannot see from an editing screen is which rule the
       * node is serving meanwhile, so the chip says that and carries its hash
       * (the CEO's second option, 2026-12-31).
       */
      runningNow: 'Running now',
      /** A set the console did not write and will not rewrite (Q19). */
      handWritten: 'Hand-written set',
    },
    /** The heading of the two cards under the sentence (CEO, 2026-12-31). */
    currentlyApplied: 'Currently applied',
    approvedBy: 'Approved by',
    applied: 'Applied',
    /**
     * The one sentence ADR-010 §2.6 allows about who did this. The node signed
     * it; the officer authorized it. "The officer signed the boundary" is on the
     * list of sentences this product may not speak.
     */
    appliedBy: 'Applied by {who} · signed by the node, {when}',
    authorizedThrough: 'Authorized through {provider}',
    /** The draft, and the heading is the honesty: nothing about it is recorded. */
    draftTitle: 'Draft — not signed, not recorded',
    /**
     * Two things that cannot both be true on one screen, resolved (CEO, 2026-12-31).
     *
     * The first draft of this line said the node knew nothing about the draft,
     * while the pane beside it showed Cedar and a hash that — by this design's
     * own decision — the node compiled. What is true is that nothing is *kept*:
     * the preview is an answer, not a record.
     */
    draftNote:
      'Not saved, not signed. The preview on the right comes from your node; nothing is recorded until you apply.',
    draftDiscard: 'Discard the draft',
    draftReview: 'Review changes',
    /**
     * The word for each slot of the sentence, for the lines that have to refer
     * to one — the change line, the choice list's own heading.
     *
     * They are the sentence's words, not the Cedar attribute's: the officer
     * changed "the smallest group", and `minSampleSize` is what the engine calls
     * the same thing in the text beside it.
     */
    slotLabels: {
      aggregate: 'the kind of answer',
      range: 'the second kind of answer',
      classes: 'the attribute classes',
      minimum: 'the smallest group',
    } as Record<string, string | undefined>,
    /** The open choice list on a slot. */
    choiceTitle: 'Allowed values for {slot}',
    choiceNote: 'These are the values this policy template defines. Anything else is a new template, not an edit.',
    changedSlot: 'changed',
    review: {
      title: 'What applying does',
      note: 'The node compiled this set and computed the hash below. Nothing is recorded until you apply.',
      /** The consequence, first, with the node's own counts. */
      impact:
        'Applying closes {agreements} and stops {sessions}. Each gets a receipt saying why. Peers pick up the new rule at their next handshake.',
      impactNone:
        'Nothing is open with any peer right now, so applying closes nothing. Peers pick up the new rule at their next handshake.',
      sentence: 'The sentence, as it will read',
      cedar: 'The exact rule both sides enforce',
      added: 'added',
      removed: 'removed',
      hash: 'Meaning hash',
      hashNote: 'Both come from the node: the second is what this set would hash to, if you applied it.',
      hashNow: 'Running now',
      hashNext: 'After you apply',
      peers: 'What your peers will see',
      peersNote: 'Every peer re-checks this hash at its next handshake — not before.',
      reason: 'Why you are changing it',
      reasonPlaceholder: 'The sentence the next reader of the history will see',
      reasonNote:
        'It goes into this organization’s own history. The published receipt carries only its hash, because the receipt is public and a reason is not.',
      recordedAs: 'Recorded as',
      recordedNote: 'Applied by you; signed and recorded by your node.',
      apply: 'Apply',
      cancel: 'Back to the draft',
    },
    signing: {
      title: 'The node is signing',
      note: 'The organization key is generated and held inside the perimeter and never leaves it. The node is signing the new set in there, on your authorization, and writing the receipt.',
      step: 'Signing the set inside the perimeter',
    },
    applied2: {
      title: 'Applied and signed',
      note: 'Version {version} is what this node now serves, and what every peer checks at its next handshake.',
      receipt: 'Open the receipt',
      history: 'See the change history',
    },
    /**
     * A signed set outside the five shapes the console compiles (Q19 of ADR-010).
     *
     * The sentence is a rendering of five policy shapes. A set an officer wrote
     * by hand can say things those shapes cannot, and a console that offered to
     * "edit" it would either rewrite it into something else or lie about what it
     * had kept. So it is shown as it was signed, nobody gets an edit control,
     * and the screen says where a change to it happens.
     */
    custom: {
      title: 'This set was written by hand',
      note: 'The console edits five shapes of policy, and this set is not one of them. It is shown exactly as it was signed, and nothing here rewrites it.',
      changeTitle: 'How this set is changed',
      changeNote:
        'An officer edits the files, signs the set with the organization’s officer key, and the deployment is rolled onto it — the way this one arrived. The console will not re-shape a set it did not write.',
    },
    refused: {
      title: 'The node did not sign it',
      note: 'Nothing changed. The boundary that was running is still running, and no receipt was written.',
      reasonExpired:
        'Your sign-in expired between the review and the apply, so the node had no authorization to sign under. Sign in again and apply the same draft.',
      /**
       * The compare-and-swap refusal (ADR-010 §2.2): the apply carries the hash
       * the officer was looking at, and the node refuses it if that is no longer
       * the hash in force. Two officers editing the same sentence is the case
       * this exists for, and the second one must see the first one's change
       * rather than overwrite it.
       */
      reasonStale:
        'Somebody else applied a change while you were reviewing this one, so the sentence you compiled against is no longer the one in force. Your draft is kept; read the new sentence and apply it again.',
      actionStale: 'Read the sentence that is in force',
      action: 'Sign in again',
    },
  },

  /** The history, which is the other half of "applied, not proposed". */
  versions: {
    title: 'Change history',
    lede: 'One row per version this node has served. Append-only: rolling back is applying an earlier sentence again, under a new signature and a new receipt.',
    columns: {
      version: 'Version',
      hash: 'Meaning hash',
      who: 'Applied by',
      when: 'When',
      change: 'What changed',
      receipt: 'Receipt',
    },
    rollback: 'Apply this sentence again',
    current: 'Running now',
    diff: 'See the diff',
    empty: 'No changes yet',
    emptyNote:
      'This node is running the set it was deployed with. The first change an officer applies is the first row here.',
  },

  /** Adding a peer: the flow where only half the four checks can be answered. */
  peers: {
    title: 'Who may ask, and under which version',
    lede: 'A peer may ask this organization something because an officer approved a version of it. Nothing else lets one in.',
    add: 'Add a peer',
    addNoteViewer: 'Approving a peer is the privacy officer’s. You are signed in as a viewer.',
    hostname: 'Its hostname',
    hostnamePlaceholder: 'name.conf-apps.superprotocol.dev',
    fetch: 'Fetch its evidence',
    fetching: 'Asking {hostname} for its evidence',
    fetchingNote: 'A public request to its well-known endpoint. It reveals nothing about this organization.',
    fetchFailed: 'That host did not answer',
    fetchFailedNote:
      'No evidence came back, so there is nothing to approve. Check the hostname; a node that is up answers this without any credential.',
    /** The card, and the sentence that keeps it honest. */
    evidenceTitle: 'What {hostname} says it is',
    /**
     * The two unanswerable checks, named under the bars they belong to rather
     * than in a paragraph beside them (CEO, 2026-12-31: two green bars out of
     * four read as "50% done" at a glance, and the grey ones have to say what
     * they are waiting for).
     */
    barNotes: { digest: 'Your decision', boundary: 'At handshake' },
    decidedLaterNote:
      'Nothing is approved until you approve it, and whether both rules agree is decided between the two enclaves at the handshake.',
    cloud: 'Cloud',
    version: 'Version it is running',
    boundaryHash: 'Its boundary',
    approve: 'Approve this version',
    approveTitle: 'What approving does',
    approveNote:
      'Approving writes this host, this cloud and this version digest into the organization’s approvals, and your node signs the new set. If {name} later runs a different version, it’s refused until someone approves it again.',
    /** The filled button of the confirmation page, as against the trigger above. */
    approveAction: 'Approve',
    revokeAction: 'Revoke',
    approving: 'The node is signing the approval',
    approved: 'Approved',
    approvedBy: 'Approved {when} by {who}',
    revoke: 'Revoke',
    revokeTitle: 'What revoking {name} does',
    approveImpactNone:
      'Nothing changes for anybody already talking to this organization. {name} is let in from its next handshake, if it is still running this version.',
    revokeImpact:
      'Revoking closes {agreements} with {name} and stops {sessions}. Each gets a receipt saying why. Its next handshake is refused at the third check.',
    revokeImpactNone:
      'Nothing is open with {name} right now. Its next handshake is refused at the third check, and nothing is pushed to it — it learns when it next asks.',
    revokeNote: 'Nothing is pushed to the peer. It learns when it next asks.',
    notApproved: 'Not approved',
  },

  /** Running something, which is the operator's half of the product. */
  sessions: {
    title: 'Sessions',
    lede: 'One row per collaboration this organization took part in.',
    start: 'Start a session',
    startNoteViewer: 'Starting a session is the operator’s. You are signed in as a viewer.',
    parameters: 'What to ask',
    kind: 'Kind of question',
    classes: 'Attribute classes',
    minimum: 'Smallest group',
    peers: 'Who to ask',
    bounded: 'Bounded by your own boundary',
    boundedNote:
      'Only what the applied sentence permits is offered here. A question your own boundary forbids is not a question this form can build.',
    launch: 'Start',
    running: 'Running',
    runningNote: 'Started {when}. The Session Room shows every step as its receipt is written.',
    open: 'Open the Session Room',
    stop: 'Stop',
    stopNote:
      'Stopping closes what was agreed with every peer in it and writes a receipt saying so. Everything that already crossed stays recorded.',
    finished: 'Finished',
    finishedNote: 'Ended {when}. Its receipts are complete and the bundle can be verified by anybody.',
    rerun: 'Run again',
    rerunNote: 'Starts a new session with the same parameters. The old one keeps its own receipts and its own id.',
    change: 'Change',
    samplingImpact:
      'Nothing open is affected: the next session this agent starts runs under the new numbers, and every session already recorded keeps the ones it ran under.',
    modelImpact:
      'Nothing open is affected. From the next session, the agent talks to the new endpoint and to no other — a model outside the approved one is refused the way an unapproved peer is.',
    changeSampling: 'What changing the sampling does',
    changeSamplingNote:
      'The agent’s next session runs under these numbers, and the settings a session ran under are archived into its bundle — which is what the determinism claim is about. Nothing already recorded changes.',
    changeModel: 'What changing the model endpoint does',
    changeModelNote:
      'Which model this agent may talk to is a trust decision: the endpoint, its pinned root and its approved version travel together, and a model outside them is refused the way an unapproved peer is.',
    modelNoteOperator: 'Changing the model endpoint is the privacy officer’s. You are signed in as an operator.',
    agentTitle: 'Agent settings',
    agentNote:
      'Both are signed state, changed the way the boundary is: review, apply, sign, receipt. They have different owners — which model this agent may talk to is a trust decision and the privacy officer’s; how it samples is the operator’s.',
    model: 'Model endpoint',
    modelOwner: 'Privacy officer',
    sampling: 'Sampling',
    rails: 'Rails',
    noRails: 'No model in this deployment, so no rails',
    samplingOwner: 'Operator',
  },

  /** Where the records come from. */
  sources: {
    title: 'Where the records come from',
    lede: 'The agent never reads a record. It asks this source for a count or a range over a class of attributes, inside the perimeter, and the boundary decides whether the answer may leave.',
    bind: 'Bind a dataset',
    bound: 'Bound',
    dataset: 'Dataset',
    datasetNote:
      'The records server is a container of this deployment; what is bound here is which of the datasets it serves this agent answers from.',
    endpoint: 'MCP endpoint',
    probe: 'Last probe',
    probeOk: 'Answered {when}',
    probeFailed: 'No answer {when}',
    classes: 'Attribute classes it exposes',
    classesNote:
      'These are properties of the dataset in the signed set, not settings of this screen: changing which classes exist, or whether the records are real, is a change to the boundary and so a privacy officer’s. A class the dataset does not declare cannot be asked about, whatever else the boundary permits.',
    syntheticTitle: 'Synthetic or real',
    synthetic: 'Synthetic records',
    real: 'Real records',
    switchToReal: 'Switch to real records',
    realNote:
      'Every session from now on is a session about people. The boundary is the same rule it was, and a refusal now matters to somebody.',
    bindNoteViewer: 'Binding a dataset is the operator’s. You are signed in as a viewer.',
    switchNote:
      'Real records change nothing about what may leave — the boundary is the same rule — but every session from then on is a session about people. The switch is signed and recorded like any other change.',
    empty: 'No source bound',
    emptyNote: 'The agent can answer nothing until a source is bound. Nothing is filled in here in the meantime.',
  },

  /** The organization itself. */
  organization: {
    title: 'Organization',
    lede: 'Who runs this deployment, under which identity provider, and with which key it signs.',
    name: 'Name',
    nameNote: 'The name every peer sees in a handshake and every receipt carries.',
    changeName: 'What renaming this organization does',
    changeNameNote:
      'The new name travels in the next handshake and into every receipt written after it. Receipts already written keep the name they were written with, which is why a rename is a change with a record of its own.',
    changeProvider: 'What changing the identity provider does',
    changeProviderNote:
      'It decides who can authorize anything here at all. The node checks the new issuer’s keys before it signs the change, and a sign-in against the old provider stops working the moment it is applied — including yours.',
    changeAction: 'Change',
    nameImpact:
      'Nothing open is affected. The next handshake and every receipt written after this one carry the new name; the ones already written keep the name they were written with.',
    providerImpact:
      'Every sign-in against the old provider stops working the moment this is applied, including yours. Nothing already signed changes, and no agreement with a peer is touched.',
    people: 'People and roles',
    peopleNote:
      'Roles come from {provider}. They are granted and revoked there, not here, so this list is what the node was told at your sign-in.',
    idp: 'Identity provider',
    issuer: 'Issuer',
    clientId: 'Client id',
    test: 'Test the connection',
    key: 'Signing key',
    keyNote:
      'Generated inside the perimeter and never exported. The deployment’s own proof is what binds it to this hardware.',
    keyCreated: 'In use since',
    rotate: 'Rotate the key',
    rotateNote:
      'A new key is generated inside the perimeter and signs everything from then on. The old one is kept for verifying old receipts, so nothing already signed stops verifying.',
    exports: 'Exports',
    exportSet: 'Download the signed set',
    exportReceipts: 'Download the receipts',
    settingsNote: 'Settings are changed by a privacy officer. Your role reads them.',
    import: 'Import an export',
    importNote:
      'After a version move or a restart on an empty volume, this node rebuilds from the pack and the applied history is gone. The import brings it back: the archive’s own chain is verified link by link, and its newest version is applied here as a new one.',
    importVerifying: 'Verifying every signature and every link',
    importRefused: 'That archive is not this organization’s',
    importRefusedNote:
      'Its first version was signed by a different officer key than the pack this node runs with. Changing officers is a re-signed pack, not an import, so the node refuses it and keeps what it has.',
    importDone: 'Imported',
    importDoneNote:
      'Version {version} of the archive is applied here as a new version, with a receipt naming where it came from. The keys it was signed with are kept as retired, so its old receipts go on verifying.',
    exportNote: 'Both are served by the node with the signatures that cover them. Neither needs this console.',
  },
} as const;
