/**
 * Every user-facing string of the **operator console** — the product the console
 * becomes once a person signs in and can change something (SUP-1389, stage 1 of
 * SUP-1375, architecture ADR-010).
 *
 * ## Why a third copy file
 *
 * `dashboard.ts` is the audit board, `product.ts` is the product surface of
 * SUP-1309 — the Session Room, the read-only console, Receipts and Verify. Those
 * strings are filmed and the glossary over them is locked. This file is the
 * surface that did not exist before: a sign-in, a boundary a person edits, an
 * apply that makes the node sign, peers added by hand, sessions started with
 * parameters, and the organization's own settings.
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
 *   *sign in*, *role*, *generation*, *draft*.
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
 * ## The sentences this surface may not speak (ADR-010 §2.6 and §6)
 *
 * Not a style preference — each one is a claim the architecture does not support,
 * and `src/copy/wording.spec.ts` fails the build if one of them appears here:
 *
 * | Never | Because |
 * |---|---|
 * | "signed by the officer", "the officer's signature" | the **node** signs, inside the perimeter, on an officer's authorized request |
 * | "hardware-verified identity", "attested officer" | the identity provider attests the person; hardware attests the deployment |
 * | "the console is attested" | the deployment is attested; the console is a screen on it |
 * | "changes take effect on peers immediately" | at their next handshake, and no earlier |
 *
 * What it says instead is fixed too: **"Applied by {who} · signed by the node"**,
 * **"Authorized through {issuer}"**, **"This change is receipt {span}"**.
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
    /** After `/auth/logout`: the provider ended the session too. */
    signedOutTitle: 'You are signed out',
    signedOutNote:
      'This browser no longer holds a session, and {provider} ended its own. What the node publishes below never needed one.',
    signedOutAction: 'Sign in again',
    /**
     * What a person may still do without an identity — **and where it is**.
     *
     * It is not here, and saying otherwise was SUP-1418: every page of the board
     * is behind the door, `/receipts` included, so the sentence that promised
     * public receipts sat above a button that sent the reader to this very
     * screen. What is public is served by the node on its own hostname, so the
     * note names that hostname and the button goes there.
     */
    publicTitle: 'What stays public',
    publicNote:
      'The proofs need no sign-in, and they are not on this hostname: the node publishes them on its own — the receipts of every session this organization took part in, the ledger of every change its officer applied, and the identity document a peer reads before it trusts anything here. Everything on this console is behind this door, reading included.',
    publicAction: 'Read the published receipts',
    publicActionNote: 'Served by the node itself, on {hostname}, to anybody who asks.',
    errors: {
      noRole: {
        title: 'Your account has no role here',
        note: '{provider} signed you in, but this organization’s console has no role for your account. An officer grants officer, operator or viewer in {provider}, and this page works the moment they do.',
        action: 'Try again',
      },
      unreachable: {
        title: '{provider} did not answer',
        note: 'The node could not reach the identity provider, so it cannot check anybody’s token and will not let anybody in. Nothing is wrong with the organization’s own data, and what the node publishes is unaffected.',
        action: 'Try again',
      },
      rejected: {
        title: 'The node rejected that token',
        note: 'The token came back from {provider} but did not pass the node’s own checks — issuer, audience, signature or expiry. Signing in again gets a fresh one; if it fails twice, the deployment’s issuer settings and {provider} disagree.',
        action: 'Sign in again',
      },
      /**
       * The provider answered and is not the deployment this organization
       * approved (ADR-010 §6, SUP-1422).
       *
       * Not about this person's token, and the screen has to say so in its first
       * line: nobody is being let in, and signing in again with a different
       * account changes nothing. What it is about is a version — the one the
       * officer approved for the provider's own deployment — so the sentence names
       * the digest comparison in the words the Settings screen uses for it.
       */
      providerUnattested: {
        title: '{provider} is not the version this organization approved',
        note: 'The provider answered, and the proof its own deployment publishes is not the one an officer approved here. The node reads no key from it and accepts nobody’s token, yours included. An officer approves the version now running, or puts the approved one back; this page works the moment one of the two is done.',
        action: 'Try again',
      },
      /**
       * The pack names no identity provider (ADR-010 §7.4).
       *
       * Not a failure: it is the path a deployment takes when its officer signs
       * out of band, and the whole read-only console of SUP-1309 is what it gets.
       * The screen says so rather than offering a sign-in that cannot exist.
       */
      noProvider: {
        title: 'This deployment has no sign-in',
        note: 'Its organization pack names no identity provider, so there is nobody for the node to authenticate and nothing here to sign in to. The console reads the boundary and records proposals, exactly as it did before, and a change is a new policy set the officer signs out of band.',
        action: 'Open the read-only console',
      },
    },
  },

  /** The three roles, and the one sentence each of them is (ADR-010 §1.4). */
  roles: {
    officer: {
      label: 'Officer',
      may: 'Applies the boundary, approves and revokes peers, changes the model endpoint and the organization, rotates the key.',
    },
    operator: {
      label: 'Operator',
      may: 'Runs sessions, binds the data source, changes sampling, exports receipts.',
    },
    viewer: { label: 'Viewer', may: 'Reads every screen behind this sign-in. Changes nothing.' },
  },

  /** The header every signed-in screen carries, the Session Room included. */
  header: {
    signedInAs: 'Signed in as',
    via: 'via {provider}',
    signOut: 'Sign out',
    roleNote: 'Your role decides which controls this console draws at all.',
    /** The who-am-I panel's own facts, straight off `GET …/whoami`. */
    whoTitle: 'Who you are signed in as',
    role: 'Role',
    provider: 'Identity provider',
    subject: 'On receipts you authorize',
    subjectNote:
      'A receipt carries this hash of your account and no name. The name beside it is read from this deployment’s own records, not from anything published.',
    authorizedUntil: 'This session ends',
    authenticatedAt: 'You last proved who you are',
  },

  /**
   * A session running out, and the two things a person can do about it.
   *
   * Both are real states of the token and neither is an error: Keycloak's access
   * tokens live five minutes (ADR-010 §6) and the dashboard refreshes silently
   * while it can. What a person has to be told is the moment it stops being
   * silent — and, separately, the moment the node will want a fresh
   * authentication before it signs.
   */
  session: {
    expiringTitle: 'This session ends in {minutes}',
    expiringNote:
      'Nothing is lost: a draft on this screen stays in this browser. Sign in again before you apply and the node has an authorization to sign under.',
    expiringAction: 'Stay signed in',
    expiredTitle: 'This session has ended',
    expiredNote:
      'The node will not accept a change without a current token. Signing in again brings you back to this screen with the draft still on it.',
    expiredAction: 'Sign in again',
    /** ADR-010 §6: an officer write needs an authentication under ten minutes old. */
    stepUpTitle: 'Prove who you are again before this is signed',
    stepUpNote:
      'You signed in {ago} ago. The node asks an officer to have authenticated within the last ten minutes before it signs anything, so that a session left open on a desk is not an authorization.',
    stepUpAction: 'Prove it again',
    ago: '{minutes} ago',
    minutes: '{count} min',
  },

  nav: {
    organization: 'Organization',
    overview: 'Overview',
    boundary: 'Boundary',
    history: 'Change history',
    peers: 'Peers',
    sources: 'Data sources',
    /** The agent's own endpoint and sampling — its own page since SUP-1405. */
    agent: 'Agent settings',
    settings: 'Settings',
    activity: 'Activity',
    sessions: 'Sessions',
    receipts: 'Receipts',
    passports: 'Agent passports',
  },

  /**
   * Editing the boundary — the flow this release exists for.
   *
   * Four states and no two of them may look alike: the **applied** sentence (what
   * the node is running and signed), the **draft** (what this person has typed and
   * nobody has compiled), the **review** (what the node compiled out of the draft,
   * validated, with the hash it would have), and what came back from the apply.
   */
  boundary: {
    title: 'What our agent may answer',
    lede: 'Not a setting the application tries to respect: the rule the enclave evaluates before anything leaves, on both sides of every exchange.',
    edit: 'Change the sentence',
    editNote: 'Applying a boundary is an officer’s. You are signed in as {role}.',
    /** The applied version, as the badge beside the sentence. */
    applied: 'Applied',
    generation: 'Generation {generation}',
    /**
     * What the header chip says, by stage (SUP-1389 review, concept-gate note 1).
     *
     * The green `Applied` chip used to stay on the header through the draft, the
     * review and the refusal, directly above a block reading `Draft — not signed,
     * not recorded`: two states on one screen and one of them untrue for the
     * thing the reader is editing. The chip is now the stage, and only the three
     * stages where a set really is in force keep the applied tone.
     */
    stageChip: {
      applied: 'Applied',
      signed: 'Applied',
      unrecognised: 'Applied',
      draft: 'Draft',
      advanced: 'Draft',
      invalid: 'Draft',
      review: 'Review',
      signing: 'Applying',
      refused: 'Not applied',
    } as Record<string, string>,
    /** The generation chip while a draft is open: it is the one being changed. */
    changingGeneration: 'Changing generation {generation}',
    /** The heading the applied facts take, so a draft never borrows them. */
    runningNow: 'Running now',
    /** ADR-010 §2.6, word for word. The node signs; the officer authorizes. */
    appliedBy: 'Applied by {who} · signed by the node',
    authorizedThrough: 'Authorized through {issuer}',
    /** Generation 0: the set in the pack, signed out of band by the officer key. */
    anchored: 'Signed out of band with the organization’s own key and mounted with the pack',
    /** The draft, and the heading is the honesty: nothing about it is recorded. */
    draftTitle: 'Draft — not signed, not recorded',
    /**
     * What a draft is, now that the preview beside it is live.
     *
     * It used to say the node knew nothing about the draft — beside an aside
     * showing the node's own compiled set, its own line counts and the hash the
     * node would give it. The issue asks for the live preview, so the preview
     * stays and the sentence tells the truth about it: the node compiles, and
     * compiling is not recording.
     */
    draftNote:
      'Not saved, not signed. The preview on the right comes from your node; nothing is recorded until you apply.',
    draftUnchanged: 'Nothing has moved yet. Change a value in the sentence and the compiled rule appears beside it.',
    draftDiscard: 'Discard the draft',
    draftReview: 'Review the change',
    /**
     * The word for each slot of the sentence, for the lines that have to refer
     * to one — the change line, the choice list's own heading, the history.
     *
     * They are the sentence's words, not Cedar's: the officer changed "the
     * smallest group", and `minSampleSize` is what the engine calls the same
     * thing in the text beside it.
     */
    slotLabels: {
      aggregate: 'the kind of answer',
      range: 'the second kind of answer',
      classes: 'the attribute classes',
      minimum: 'the smallest group',
      raw: 'raw records',
      'free-text': 'free text',
    } as Record<string, string | undefined>,
    /** The same words where the line is already about a slot, so no article. */
    movedLabels: {
      aggregate: 'kind of answer',
      range: 'second kind of answer',
      classes: 'attribute classes',
      minimum: 'smallest group',
    } as Record<string, string | undefined>,
    /** The open choice list on a slot. */
    choiceTitle: 'Allowed values for {slot}',
    choiceNote: 'These are the values this policy template defines. Anything else is a new template, not an edit.',
    /** The same heading on a slot whose value is a list: a choice adds or drops. */
    choiceListNote:
      'Every class your organization’s signed entity set declares. Switch one off to narrow the boundary; nothing here can name a class that set does not have.',
    changedSlot: 'changed from {previous}',
    /**
     * The floor, which is a field and not a list (SUP-1400).
     *
     * No signed document bounds it: the compiler takes any whole number of at
     * least one, and what is too low is the officer's judgement to make
     * (`boundary-compile.ts`). Five round numbers in a list here would be this
     * screen inventing a constraint the set does not have — so it is typed, and
     * the refusal, where there is one, is the node's and is rendered verbatim.
     */
    numberTitle: 'The smallest group this boundary allows',
    numberNote:
      'A whole number of people. Nothing in the signed set bounds it, so nothing here offers you a list: your node checks the number and refuses one it cannot compile.',
    review: {
      title: 'What you are about to apply',
      note: 'The node compiled this set, checked it against the organization’s schema and computed the hash below. Nothing is signed until you apply.',
      /**
       * Whose engine this text is for, which is one engine (ADR-003 §4, SUP-1457).
       *
       * It read *“The rule both engines will evaluate”*, and no peer ever loads
       * this text: the requester evaluates the canonical request against its own
       * set before sending and the responder evaluates the same request against
       * its own on receipt, so what both engines evaluate is the *request*. A
       * reader who took the pane at its word had the peer running this rule
       * inside its own perimeter.
       *
       * The heading names the one engine and the note under it answers the
       * question the heading now raises — rather than both halves in one
       * uppercase eyebrow, which is where “THE RULE BOTH EN…” came from.
       */
      cedar: 'The rule this node’s engine evaluates',
      cedarNote: 'The peer’s engine evaluates the same request against its own rule; it never loads this text.',
      added: 'added',
      removed: 'removed',
      diffCount: '{added} added · {removed} removed',
      unchanged: 'The compiled set is the one running now.',
      hash: 'Meaning hash',
      hashNow: 'Running now',
      hashNext: 'After you apply',
      note2: 'The hash is the node’s answer to this draft, not a value this screen worked out.',
      peers: 'What your peers will see',
      peersNote:
        'Every peer compares this hash against its own set at its next handshake, and no earlier. Nothing is pushed to anybody.',
      closes: 'What this closes',
      /**
       * The consequence with the node's own numbers, and the first line of the
       * block (CEO review of the concept, 2026-12-31).
       *
       * `wouldClose` comes back from the preview the officer is looking at
       * (ADR-010 appendix), so this is countable before anything is applied —
       * and the version with nothing open is a sentence rather than two zeroes.
       */
      closesCounted: 'Applying closes {agreements} and stops {sessions}. Each gets a receipt saying why.',
      closesNothing: 'Nothing is open with any peer right now, so applying closes nothing.',
      closesNote:
        'Anything already agreed under the set running now is closed when this is applied, and the peer re-handshakes under the new one. A run in flight stops and says why in its own receipt.',
      recordedAs: 'Recorded as',
      recordedNote:
        'The receipt carries your role, a hash of your account, a hash of the token this request came with, the issuer that authorized it and both meaning hashes. It carries no name and no free text, because it is published.',
      /**
       * Why the change was made, which the node records and publishes a hash of
       * (ADR-010 §2.2 and §2.3).
       *
       * The apply carries a `reason` and the node refuses one without it. The
       * words stay in this deployment's own sealed store, for the organization's
       * auditor; what the published receipt carries is `change.reason_hash`, so
       * the field is the one place on this surface where free text is both
       * required and safe.
       */
      reason: 'Why this change',
      reasonNote:
        'Kept in this deployment’s own records for your auditor. The published receipt carries a hash of these words and not the words.',
      reasonPlaceholder: 'The ethics board raised the floor for this study',
      reasonMissing: 'Your node records a reason with every change, so the apply opens once there is one.',
      apply: 'Apply',
      /**
       * Under the button, because the button is an imperative and the officer is
       * not the one who signs (ADR-010 §2.6).
       *
       * `Apply and sign` said the one thing the record forbids, in the one place
       * a person reads before they act. The split is the whole chain of custody
       * in six words: they apply, their node signs and records it.
       */
      applyNote: 'Your node signs and records it.',
      cancel: 'Back to the draft',
    },
    /**
     * The validator refused the compiled set.
     *
     * Its own state and not a red line on the draft: the node compiled, the
     * schema check failed, and the whole of what the officer can act on is the
     * validator's own message. Nothing was signed and nothing is in force
     * differently.
     */
    invalid: {
      title: 'The compiled set did not pass the schema check',
      note: 'Nothing was signed and nothing changed. The boundary running now is still running. This is the validator’s own message, as the node returned it.',
      /** The 422's own field, which is which part of the sentence it is about. */
      field: 'The part of the sentence it is about',
      action: 'Back to the draft',
    },
    /**
     * The summaries, where a change made one of them stale (ADR-010 §2.2).
     *
     * `@summary` is the officer's own reading of a rule and lives inside the
     * hashed Cedar AST, so it travels under the same meaning hash as the rule it
     * describes — which is exactly why the node will not write one and refuses an
     * apply that leaves one out. They are pre-filled here from the set in force;
     * the fields appear only for the rules whose reading names a value this draft
     * moved, because a column of six text fields on every draft is six questions
     * nobody asked.
     */
    summaries: {
      title: 'How these rules read, now that the value moved',
      note: 'Your node will not rewrite a reading you wrote: the line is part of the rule and travels under the same meaning hash. These still name the old value.',
      rule: 'The rule',
    },
    /**
     * A set this console does not apply changes to, with a sentence to read.
     *
     * Two deployments land here and the document does not tell them apart, so
     * neither does this: a node whose rules are outside the shapes the sentence
     * has slots for (Q19), and a node that keeps no applied state to record a
     * generation in — the read-only product of ADR-009. What is true of both is
     * what it says.
     */
    readOnly: {
      title: 'This boundary is not changed from here',
      note: 'This deployment applies nothing through the console — either its rules are outside the shapes this screen edits, or it keeps no applied state for a change to be recorded in. The sentence above is the set it is running, and the Cedar beside it is that set in full.',
    },
    signing: {
      title: 'The node is signing',
      note: 'The organization signing key is generated and held inside the perimeter and never leaves it. The node is signing the new set in there, on your authorization, and writing the receipt.',
      step: 'Signing the set inside the perimeter',
    },
    done: {
      title: 'Applied and signed',
      note: 'Generation {generation} is what this node now serves. Every peer compares the new hash against its own set at its next handshake.',
      receipt: 'This change is receipt {span}',
      /**
       * What that span id is good for, said where the id is (ADR-010 §5, amended
       * on SUP-1380 and again on SUP-1431).
       *
       * It used to say the id resolved "until the next restart", because the
       * ledger's span store was emptied at every start. The store is on the state
       * claim now and a restart appends to it, so the id keeps resolving — and
       * the sentence that promised less than the node delivers would send an
       * officer to the change history for a receipt the ledger still serves.
       * The key a receipt was signed under still dies with its process, which is
       * what the first half says and why the node publishes its key history.
       */
      receiptNote:
        'A receipt is signed by a key that exists only in the node process that wrote it, and the published ledger keeps it across restarts. The signed record of the change outlives every restart, and the change history is where to read it.',
      openReceipt: 'Open the receipt',
      history: 'See the change history',
    },
    /** The apply failed, and what is in force is what was in force before. */
    refused: {
      title: 'The node did not sign it',
      note: 'Nothing changed. The boundary that was running is still running, and no receipt was written.',
      expired:
        'Your sign-in expired between the review and the apply, so the node had no authorization to sign under. Sign in again and apply the same draft.',
      stale:
        'Somebody else applied a change while this draft was open, so the set you compiled against is not the one running. Reload the applied sentence and make the change again on top of it.',
      failed:
        'The node could not finish writing the new generation. It swaps the rule only after the set, the signature and the receipt are all written, so a failure half-way leaves the previous set in force rather than a partial one.',
      action: 'Sign in again',
      reload: 'Reload the applied sentence',
    },
    /**
     * Advanced mode: the Cedar text, edited directly, through the same validation.
     *
     * Not a second path and not a bypass. The text goes to the same compile,
     * schema check, hash and apply the sentence does — what changes is only which
     * of the two a person is typing into. An officer who needs a rule the five
     * templates have no slot for is the reason it exists.
     */
    advanced: {
      show: 'Edit the Cedar directly',
      hide: 'Back to the sentence',
      title: 'The set, as the officer writes it',
      note: 'The same compile, the same schema check, the same hash and the same apply. The sentence above is read back out of whatever this produces, and a rule the sentence has no slot for simply does not appear in it.',
      label: 'The policy set',
      validate: 'Review the change',
    },
    /**
     * The set this node loaded is not one the slot reader recognises (ADR-010 Q19).
     *
     * An officer who hand-wrote a policy outside the five committed shapes gets a
     * console that reads it and refuses to rewrite it, because a rewrite is the
     * one failure mode nobody could audit: the sentence would be true of a set
     * nobody signed. The Cedar is beside it, in full, and the way to change it is
     * the way it was written.
     */
    unrecognised: {
      title: 'This set is not one the sentence can describe',
      note: 'Its rules are outside the shapes this console edits, so there is no sentence to show and nothing here will rewrite them. The set is beside this, in full, exactly as it was signed.',
      how: 'How to change it',
      howNote:
        'Edit the policy files, sign the set with the organization’s officer key and deploy it with the pack, as this deployment was deployed. A set the console cannot describe is a set it will not silently reshape.',
    },
  },

  /**
   * The change history, which is the other half of "applied, not proposed".
   *
   * Rendered from the `boundary.applied` receipts and nothing else: a console
   * that can change the rule has to be a console that shows every change it made
   * from the same records an auditor would read.
   */
  history: {
    title: 'Change history',
    lede: 'One row per generation this node has served, read from its own receipts. Append-only: rolling back is applying an earlier sentence again, under a new signature and a new receipt.',
    columns: {
      generation: 'Generation',
      when: 'When',
      who: 'Applied by',
      moved: 'What moved',
      hash: 'Meaning hash',
      receipt: 'Receipt',
      rollback: 'Roll back',
    },
    /** ADR-010 §2.6's line, for the places that render it as one string. */
    line: '{when} · {who} · {moved} · meaning hash {previous} → {hash}',
    rollback: 'Apply this sentence again',
    rollbackNote:
      'A rollback is a new generation whose meaning is an older one. History is never rewound, and the receipt says which generation it came back to.',
    current: 'Running now',
    anchored: 'From the pack',
    receipt: 'Open',
    chain: 'Unbroken chain back to the set the officer signed',
    chainNote:
      'Each row’s previous hash is the row below it, back to generation 0, which is the set in the signed pack. Verify replays the same chain and fails a set it cannot reach this way.',
    /**
     * What a span id in the receipt column is, and what it resolves to
     * (ADR-010 §5, amended on SUP-1380 and again on SUP-1431).
     *
     * The row *is* the record; the span is the receipt that record was emitted
     * as. They are still two things with two purposes — the record is what
     * `verify` replays — but since the ledger's store lives on the claim they are
     * no longer two lifetimes, and the column says so rather than warning about a
     * restart that no longer takes the receipt away.
     */
    receiptLifetime: 'What a receipt id resolves to',
    receiptLifetimeNote:
      'The span id is the receipt this change was written as. Receipts are signed by a key that exists only in the node process that wrote them, and the published ledger keeps every one of them across restarts; the signed record in the hash column is what verify replays.',
    empty: 'No changes yet',
    emptyNote:
      'This node is running the set it was deployed with. The first change an officer applies is the first row here.',
  },

  /**
   * Who may ask this organization anything — applied, not proposed (ADR-010
   * §4.4, SUP-1419).
   *
   * The screen where an officer does the four things the epic's definition of
   * done names: inspect a hostname, approve a version for a cloud, revoke one,
   * and import the pinned root that has to exist before any of it. The refusals
   * are not here: an apply on this screen is refused the same five ways a
   * settings apply is, and {@link operator.settings} is where those sentences
   * live, because a person who learned what a 409 means on the boundary screen
   * should meet the same sentence here rather than a paraphrase of it.
   */
  peers: {
    title: 'What this organization has approved',
    lede: 'A peer may ask this organization something because an officer approved a version of it. Nothing else admits one.',
    add: 'Inspect a host',
    addNote: 'Approving a peer is an officer’s. You are signed in as {role}.',
    hostname: 'Its hostname',
    hostnamePlaceholder: 'name.conf-apps.superprotocol.dev',
    /** The cloud an unknown host is checked against, which decides the root. */
    inspectCloud: 'Cloud it runs on',
    inspectCloudNote:
      'Which cloud’s pinned root its evidence is checked against. Leave it empty for a host this organization already approves — the applied trust names its cloud.',
    inspectBuild: 'Collecting-cloud API build',
    fetch: 'Fetch its evidence',
    fetching: 'Asking {hostname} for its evidence',
    fetchingNote:
      'A request to its well-known endpoint over a pinned channel. It reveals nothing about this organization, and nothing is approved by asking.',
    fetchFailed: 'That host did not answer',
    fetchFailedNote:
      'No evidence came back, so there is nothing to approve. Check the hostname; a node that is up answers this without any credential.',
    hostnameMissing: 'Type the hostname of the host to ask.',
    /** The card, and the sentence that keeps it honest. */
    evidenceTitle: 'What {hostname} says it is',
    answeredNow: 'Answered by the evidence',
    /**
     * The sub-label under each of the two grey bars (SUP-1389 review, item 7).
     *
     * The paragraph under the strip has always explained them, but a reader
     * giving the screen ten seconds sees two full bars and two empty ones and
     * reads *two of four failed*. A word under each bar is what turns "not
     * passed" into "not yet", and it is the only part of this card that has to
     * survive being glanced at.
     */
    decidedByYou: 'Your decision',
    decidedLater: 'At handshake',
    decidedLaterNote:
      'Two of the four checks cannot be answered here: nothing is approved until you approve it, and whether both rules agree is decided between the two enclaves at the handshake. Neither is drawn as passed.',
    /** The node’s own sentence behind a check it refused at, rendered verbatim. */
    checkRefused: 'What the node reported',
    cloud: 'Cloud',
    build: 'Cloud build',
    version: 'Version it is running',
    listingVersion: 'Approved as',
    channel: 'Channel it was asked over',
    published: 'Evidence published',
    hardwareBound: 'Signer bound to measured hardware',
    hardwareBoundYes: 'yes',
    hardwareBoundNo: 'no',
    /** `identity.json`, which is this application's document and not the platform's. */
    identity: 'Identity it published',
    identityNote:
      'Served over the same pinned channel as the evidence. It is this application’s own document rather than anything the cloud vouches for, which is why reading it is not one of the four checks.',
    identityKeys: 'Keys in that document',
    keyUse: {
      identity: 'identity',
      receipt: 'receipt',
      signing: 'organization signing',
      retired: 'retired signing',
    },
    identityMissing: 'It served no identity document',
    rootPinned: 'Chains to a root we pinned',
    rootMissing: 'Chains to a root we have not pinned',
    rootMissingNote:
      'This console cannot pin a cloud root: pinning one verifies the quote embedded in the root certificate against a live control plane, which happens with the command-line tool. Until a root for this cloud is imported, a version of this host cannot be approved.',
    /** Approving the version the card is about. */
    approve: 'Approve this version',
    approveTitle: 'What you are about to approve',
    approveNote:
      'Approving writes this host, this cloud and this version digest into the organization’s applied trust, and the node signs the new generation. A peer running anything else stops at the third check.',
    approveAsLabel: 'Approve it as',
    approveAsNote:
      'The listing version this digest is published as. It is recorded with the approval and nothing else.',
    approveAsMissing: 'Name the listing version this digest is published as.',
    approving: 'The node is signing the approval',
    /** Adding a host the trust in force does not name at all. */
    addTitle: 'Add this host as a peer',
    addNote2:
      'It is not a peer of the trust in force, so approving a version of it adds it and approves that version in one change — one generation, one receipt, and a peer that is either askable or absent.',
    addOrganization: 'Organization it is',
    addOrganizationNote: 'The name the signed trust knows it under. Sessions name peers by it.',
    addDisplayName: 'What to call it on screen',
    addFieldsMissing: 'Name the organization and what to call it before adding it.',
    addAndApprove: 'Add it and approve this version',
    /** The applied table. */
    approved: 'Approved',
    /** The same shape as the boundary's: the node signs, the officer authorizes. */
    approvedBy: 'Approved {when} · applied by {who} · signed by the node',
    approvedUnknown: 'Approved by the officer who signed the pack',
    observed: 'last observed running {digest}',
    revoke: 'Revoke',
    revokeTitle: 'Revoke {digest} of {name}',
    revokeNote:
      'The next handshake stops at the third check. Anything already agreed with this peer is closed when the revocation is applied, and it learns why by re-handshaking.',
    revokeCloses: 'Revoking closes {agreements} with {name} and stops {sessions}. Each gets a receipt saying why.',
    revokeClosesNothing: 'Nothing is open with {name} right now.',
    revokeConfirm: 'Revoke',
    revokeConfirmNote: 'Your node signs and records it.',
    revokeCancel: 'Keep the approval',
    revoking: 'The node is signing the revocation',
    notApproved: 'Not approved',
    notApprovedNote:
      'It is a peer of the trust in force with no approved version, so its next handshake is refused at the third check with the version it is running in the receipt. Inspect it to approve one.',
    inspect: 'Inspect',
    columns: {
      organization: 'Organization',
      hostname: 'Hostname',
      cloud: 'Cloud',
      version: 'Approved version',
      approved: 'Applied',
    },
    sourcePack: 'on the signed pack',
    sourceApplied: 'added from this console',
    empty: 'No peer is approved',
    emptyNote:
      'Nobody may ask this organization anything until an officer approves a version of them. A handshake from an unapproved host stops before the boundary is consulted.',
    /** Importing the pinned-root document the command-line tool produced. */
    importTitle: 'Import a pinned root',
    importNote:
      'A cloud root is pinned outside this console, with the command-line tool cohort-agent policy pin-root, which verifies the quote embedded in the root certificate against a live control plane. What arrives here is the document that run wrote: the node checks its shape, that the fingerprint in it is the fingerprint of the certificate in it, and that the verdict passed on a trusted network. It cannot re-verify the quote, and the receipt says so.',
    importAction: 'Choose the document',
    importNoFile: 'No document chosen',
    importSubmit: 'Import',
    importing: 'The node is signing the new generation',
    importChosen: '{name}, {size}',
    importUnreadable: 'That file is not JSON this console can read, so nothing was sent.',
    importSummary: 'Root {name} of cloud {cloud}, pinned by {who} on {when}',
    importVerifiedBy:
      'The quote was verified by the command-line tool at pin time, on the machine it was run on, and not by this enclave. The receipt records it as such.',
    importDone: 'Imported as generation {generation}. Hosts on {cloud} can be approved from now on.',
    /** The change history of the trust chain, from the node's own records. */
    historyTitle: 'Every change to who may ask',
    historyNote:
      'One row per generation of the applied trust, from this node’s own signed records. Append-only: revoking is a new generation, a new signature and a new receipt, not a row that disappears.',
    historyColumns: { generation: 'Generation', when: 'When', who: 'Who', moved: 'What changed', hash: 'Trust hash' },
    historyCurrent: 'in force',
    historyAnchored: 'the section the officer signed in the pack',
    historyEmpty: 'No change yet',
    historyEmptyNote:
      'This node is running the trust section its pack was signed with. The first change an officer applies is the first row here.',
    /** The line in the *what changed* column, one per kind of generation. */
    movedAnchor: 'the section the officer signed',
    movedAdded: 'added {name}',
    movedApproved: 'approved {digest} for {name}',
    movedRevoked: 'revoked {digest} of {name}',
    movedRevokedAll: 'revoked every version of {name}',
    movedRoot: 'pinned the root of {cloud}',
    movedNothing: 'no change recorded',
  },

  /** Running something, which is the operator's half of the product. */
  sessions: {
    title: 'Sessions',
    lede: 'One row per collaboration this organization took part in. A session is started here, with parameters the node signs.',
    start: 'Start a session',
    startNote: 'Starting a session is an operator’s. You are signed in as {role}.',
    /**
     * A node whose pack carries no study brief (SUP-1454).
     *
     * Not a fault and not an empty form: `GET /internal/console/sessions/template`
     * serves no `parameters` there, so there is no question to choose among the
     * parts of — and a node with a published vocabulary and no brief of its own is
     * a laboratory, which answers sessions rather than starting them. The screen
     * says which deployment this is, the way the agent settings say a pack
     * declares no model.
     */
    noBrief: 'This organization states no study brief',
    noBriefNote:
      'Its signed pack carries no question of its own, so a session started here would have nothing to ask. This deployment answers the sessions its peers start, under the boundary on this console.',
    parameters: 'What to ask',
    parametersNote:
      'Only what the applied sentence permits is offered here, and k is bounded by the passport this session would act under. A question your own boundary forbids is not a question this form can build.',
    kind: 'Kind of answer',
    classes: 'Attribute classes',
    classesUndeclared: 'not declared in the boundary',
    minimum: 'Smallest group',
    bounds: 'The passport allows {kMin} to {kMax}',
    /**
     * Why the floor is a figure and not a field (SUP-1420).
     *
     * `sessionParametersSchema` carries no `minSampleSize`, on purpose: it is the
     * floor the boundary tests, and an operator who could lower it on the way into
     * a session would be editing the boundary from the session screen. The
     * approved frame drew a number input here; the node takes no such parameter,
     * and a control with nothing behind it is the one thing this surface may not
     * draw. The card says what is true instead.
     */
    minimumNote:
      'The floor your study brief states, and not something a session changes: lowering it is a boundary change your officer applies.',
    peers: 'Who to ask',
    peersUnapproved: 'not approved',
    criteria: 'What to ask about',
    criteriaNote:
      'Your brief’s own criteria. Which of them this session asks is yours; how each is compared is the study’s, and where the published vocabulary closes a criterion’s domain you choose among its members.',
    criteriaUnnamed: 'not in the published vocabulary',
    launch: 'Start the session',
    launching: 'The node is signing the session',
    launchingNote:
      'It mints the session id, signs the parameters you chose and writes the first receipt. Everything after that is the Session Room.',
    cancel: 'Discard this question',
    /** What the node's own `min(1)` would refuse, said before the control is pressed. */
    missing: {
      peers: 'Choose at least one organization to ask.',
      classes: 'Choose at least one attribute class this session is about.',
      criteria: 'Choose at least one criterion, and at least one member of each criterion you ask.',
    } as Record<string, string>,
    running: 'Running',
    runningNote: 'Started {when}. The Session Room shows every step as its receipt is written.',
    /** What the node answered the start with: the id it minted, and whom it is asking. */
    startedNote: 'Your node minted {id} and is asking {asking}. Every participant files its receipts under that id.',
    open: 'Open the Session Room',
    stop: 'Stop',
    /**
     * Where the stop would have been for a role that may not take it
     * (SUP-1443).
     *
     * `POST /internal/console/sessions/<id>/stop` is the same `sessions.run`
     * the start is, so a viewer is refused it with `requiredRole: operator` —
     * and the running card drew the button anyway, gated on the session's own
     * `stoppable` and never on the person. Its own sentence rather than
     * {@link startNote}: what is absent here is the end of a session, and a
     * note about starting one standing under a card about stopping would
     * explain the wrong control.
     */
    stopRole: 'Stopping a session is an operator’s. You are signed in as {role}.',
    /** ADR-010 §5.1: the one session that cannot end, and why. */
    notStoppable:
      'This is the session this deployment falls back to. Everything not bound to an exchange keeps filing into it — a start-up record, a malformed envelope’s refusal — so it has no end to write, and your node refuses to write one.',
    stopTitle: 'Stop this session',
    /** Counted by the store the stop will empty, never by this screen. */
    stopImpact: 'This closes {agreements} and stops {runs} half-way.',
    stopNote:
      'Stopping closes what was agreed and writes a receipt saying so. Everything that already crossed stays recorded, and nothing is undone.',
    stopConfirm: 'Stop the session',
    stopConfirmNote: 'Your node signs and records it.',
    stopCancel: 'Let it run',
    rerun: 'Run again',
    rerunNote:
      'Starts a new session with the same parameters. The old one keeps its own receipts and its own id. Your node serves a session’s parameters as a hash and not as a document, so this re-runs the question this screen asked and never another row’s.',
    rerunAction: 'Ask the same question again',
    /** The agent itself, which is two settings with two different owners. */
    agentTitle: 'Agent settings',
    agentNote:
      'The endpoint the agent calls is a trust decision and an officer’s. What it samples with is the operator’s. Both are signed state, changed the same way the boundary is: apply, sign, receipt.',
    endpoint: 'Model endpoint',
    endpointNote:
      'Verified over a pinned channel against the roots this organization pinned and the digests its pack approves, before the first call of every session.',
    endpointRole: 'Changing the endpoint is an officer’s. You are signed in as {role}.',
    hostname: 'Hostname',
    cloud: 'Cloud',
    cloudNote:
      'Which cloud collects this endpoint’s evidence. A cloud this organization pins no root for is refused when you apply it, because an endpoint there could not be verified at all.',
    cloudBuild: 'Cloud API build',
    basePath: 'Base path',
    basePathNote: 'The OpenAI-compatible path on that host.',
    samplingRole: 'Changing the sampling is an operator’s. You are signed in as {role}.',
    model: 'Model',
    sampling: 'Sampling',
    temperature: 'Temperature',
    topP: 'Top-p',
    seed: 'Seed',
    maxOutputTokens: 'Maximum output tokens',
    samplingNote:
      'Archived into every session’s own bundle, because the determinism this application claims is a claim about these four numbers as much as about the prompts.',
    apiKey: 'Model credential',
    apiKeyNote:
      'Held with the organization’s other credentials, inside the perimeter. The node serves no field for it at any role and it is in no receipt — so this console cannot tell you whether one is set, and does not pretend to.',
    saveSampling: 'Apply the sampling',
    saveEndpoint: 'Apply the endpoint',
    /**
     * A pack that declares no model dependency — every laboratory of the cohort.
     *
     * Not a fault and not an empty form: the settings document carries no `model`
     * and no `sampling` at all there, and the node answers a change to either with
     * 422 naming the section. The screen says which deployment this is.
     */
    noModel: 'This deployment calls no model',
    noModelNote:
      'Its organization pack declares no model dependency, so there is no endpoint to point anywhere and nothing to sample with. The laboratories of a cohort answer from their own records and never reason over them.',
  },

  /**
   * The words every settings apply shares, whichever of the three screens it is
   * on (ADR-010 §5.2–5.5, SUP-1405).
   *
   * One group and not three copies, because the five sections have one apply, one
   * compare-and-swap and one set of refusals behind them: a 409 on the shared
   * generation counter, a 422 with the field the signed set makes uncheckable, and
   * a 403 that is either the role or the step-up. A reader who learns what each
   * of those means on the agent settings should meet the same sentence on the
   * organization screen rather than a paraphrase of it.
   */
  settings: {
    /** Above the control, where the node records a reason for every generation. */
    reason: 'Why this is changing',
    reasonNote:
      'Recorded with the change, as a hash in the published receipt and in full in this deployment’s own records. The node refuses a change without one.',
    reasonMissing: 'The node records a reason with every change, so it will not apply one without it.',
    apply: 'Apply',
    applyNote: 'Your node signs and records it.',
    discard: 'Discard the changes',
    /** While the node is signing the new generation. */
    signingTitle: 'The node is signing',
    signingNote:
      'The organization signing key is generated and held inside the perimeter and never leaves it. The node is signing the new settings in there, on your authorization, and writing the receipt.',
    /** 200: the generation is on the state volume and the receipt is written. */
    doneTitle: 'Applied and signed',
    doneNote: 'Generation {generation} is what this node now runs under.',
    /**
     * The receipt, and what a receipt id resolves to — said where the id is.
     *
     * The same two sentences the boundary's apply ends on, deliberately: the
     * receipt key dies with its process, the published ledger keeps the receipt
     * anyway because its store is on the state claim, and the signed record of
     * the change is what `verify` replays (ADR-010 §5, amended on SUP-1380 and
     * again on SUP-1431).
     */
    receipt: 'This change is receipt {span}',
    receiptNote:
      'A receipt is signed by a key that exists only in the node process that wrote it, and the published ledger keeps it across restarts. The signed record of the change outlives every restart.',
    /** 409 on the counter the whole organization shares (§3.3). */
    staleTitle: 'This screen was drawn against an earlier generation',
    staleNote:
      'Somebody else applied a change while this one was open — a setting, a peer approval or the boundary, which all move the same counter. Nothing of yours was applied. Read what is in force and make the change again on top of it.',
    staleAction: 'Read what is in force',
    /** 422: the signed set or the pinned roots make the value uncheckable. */
    uncheckableTitle: 'Your officer has not declared this',
    uncheckableNote:
      'The node checks a setting against something that is signed — the entity set in force, the cloud roots this organization pinned — and refuses what it cannot check rather than applying a value whose first use would fail. Nothing was applied, and this is the node’s own answer:',
    uncheckableField: 'The field',
    /** 403 `reason: role`: the node accepted the token and refused the act. */
    forbiddenTitle: 'This section is not yours to change',
    forbiddenNote:
      'The node accepted your sign-in and will not let this role change this section. It needs {required}, and you are signed in as {role}. Nothing was applied.',
    /**
     * 403 `stale-auth`: the node answered, and what it wants is a fresh
     * authentication before it signs (ADR-010 §6).
     *
     * Its own state and not {@link failedTitle}, because that sentence would be
     * false twice here — the node *did* answer, and nothing could have landed. The
     * step-up gate above a draft narrows the window and does not close it:
     * `whoami` is re-read every thirty seconds, so an officer whose `auth_time`
     * crosses ten minutes mid-draft can still press Apply inside it (CTO review
     * of PR #110). A 401 shares this state, because the dashboard's own session
     * being gone has the same remedy.
     */
    staleAuthTitle: 'Prove who you are again before this is signed',
    staleAuthNote:
      'The node refused this change and applied nothing: it asks an officer to have authenticated within the last ten minutes before it signs anything, so that a session left open on a desk is not an authorization. Nothing was written and nothing is half-applied. Sign in again and apply the same change — it is still on this screen.',
    staleAuthAction: 'Prove it again',
    /**
     * The node holds the thing and refuses the act in the state it is in
     * (ADR-010 §5.1, SUP-1420).
     *
     * Stopping the session this deployment falls back to, and stopping an id it
     * has no store for. Its own sentence and not {@link staleTitle}, which would
     * send somebody to re-read a screen that is perfectly current, and not
     * {@link failedTitle}, which would claim the node might not have answered. The
     * node's own line is printed under it, because the reason is the whole answer.
     */
    stateTitle: 'This session cannot be stopped',
    stateNote:
      'The node answered and changed nothing. Nothing about this screen is out of date and nothing of yours is half-applied — what it refused is the state, and this is the node’s own answer:',
    /** The node did not answer, or the answer was lost on the way back. */
    failedTitle: 'The node did not sign it',
    failedNote:
      'Nothing has been read back yet. The node writes the generation, the signature and the receipt before it answers, so a failure half-way leaves the previous settings in force rather than a partial one — and an answer that was lost may have landed. Reading what is in force is what says which.',
    /**
     * Which hop answered, where the answer was not the node's (SUP-1446).
     *
     * Every route of this console answers JSON; a refusal with an HTML body in it
     * came from something in front of the node — the cluster's ingress, a gateway,
     * a proxy — and the node was never asked. Printed under {@link failedNote}
     * rather than replacing it, because the sentence above stays true: a 502 or a
     * 504 can sit over a write that did land, and the re-read is still what says
     * which. What this line adds is the one thing an operator needs to know where
     * to look, which is that the refusal is not the node's.
     */
    failedGateway:
      'What refused it was not the node: something in front of it answered {http} with a page of its own, so nothing the node would have said reached this screen. An operator of this deployment is who can see which hop that was.',
    /**
     * A body refused for its size, in front of the node or by it (SUP-1446).
     *
     * Its own state and not {@link failedTitle}, whose sentence would be false in
     * both directions here: the request was read far enough to be measured and
     * then refused whole, so nothing was parsed, nothing was applied and nothing
     * could have landed — and the re-read that panel offers would show the
     * generation that never moved. The note says *where* rather than *what to
     * press*, because on the stand this was the cluster's ingress refusing an
     * archive at its own 1 MB default, which is neither the node's answer nor
     * anything an officer can change from this screen.
     */
    tooLargeTitle: 'This was refused for its size',
    tooLargeNote:
      'The request was measured and refused whole, so nothing was parsed, nothing was applied, and the generation in force is the one that was in force before. An archive grows with every generation this organization has applied, and a deployment whose ingress or node caps the body below it will refuse the larger one every time — which makes this an operator’s to raise, not something to retry from here.',
    /** `editable: false`: a pack that names no provider applies nothing (§7.4). */
    readOnlyTitle: 'These settings are not changed from here',
    readOnlyNote:
      'This deployment keeps no applied state, so there is nothing for a change to be recorded in. The values below are the ones its signed pack carries, and changing them is a re-signed pack deployed the way this one was.',
    /** A section the served `editableBy` does not name at all. */
    notEditable: 'Nothing on this deployment changes this section.',
    /** The sentence that stands where a control would have been, by section. */
    role: 'Changing this is {required}. You are signed in as {role}.',
    generation: 'Generation {generation}',
    changed: 'changed',
    /** What is in force, beside a field somebody has typed over. */
    wasApplied: 'applied: {value}',
  },

  /** Where the records come from. */
  sources: {
    title: 'Where the records come from',
    /**
     * What this screen may claim about reading, which is narrower than it read
     * until 0.2.2 (SUP-1423).
     *
     * It said *"The agent never reads a record. It asks this source for a count
     * or a range over a class of attributes"* — and two lines below it the card
     * draws the records server's own tool names, as the client negotiated them:
     * `search_notes`, `read_note`, `list_cohort_candidates`, `list_datasets`.
     * There is no count tool and no range tool: the agent reads notes through
     * this server and derives the count itself, and it is the egress gateway
     * (ADR-004 §3) that turns what leaves into a bucketed range. A reader who
     * compared the sentence with the list underneath it was right to conclude the
     * sentence was false.
     *
     * What is true, and what it says now: nothing the agent reads is a file it
     * opened — every read is a tool call to this server, inside the perimeter —
     * and a record is not what crosses the boundary, an envelope is.
     */
    lede: 'The agent reads no record from disk. Everything it reads comes through this records server, over MCP, inside the perimeter — and what leaves is an envelope the boundary admits, never a record.',
    server: 'Records server',
    serverNote:
      'A container of this deployment’s own Pod, reachable from inside the perimeter only. Its address is part of the measured spec and is not a setting.',
    datasets: 'Datasets it serves',
    datasetsNote:
      'Everything this deployment could bind: what the records server lists over MCP, this organization’s own identifier set where it holds one, and every dataset the signed entity set declares. Binding one is what decides which records a session reads.',
    /** On a row: this is the one the apply below would bind. */
    choose: 'Choose this dataset',
    bind: 'Bind this dataset',
    bound: 'Bound',
    undeclared: 'Not in the signed boundary',
    undeclaredNote:
      'The signed entity set declares no dataset of this name, so the engine has nothing to evaluate a request against and the node will not bind it. Declaring it is a boundary change, which is an officer’s.',
    classes: 'Attribute classes',
    classesNote:
      'Read from the signed entity set, not from this screen: which classes exist is part of what the officer signed. Changing them is a boundary change.',
    openBoundary: 'Open the boundary',
    syntheticTitle: 'Synthetic or real',
    synthetic: 'Synthetic records',
    real: 'Real records',
    syntheticNote:
      'Every screen of a session over synthetic records carries the synthetic marker, and so does every frame of a recording of it. A dataset the source reports as real carries no marker, and the first session after that is a session about people.',
    realWarning:
      'The boundary is the same rule it was. What changes is who a refusal matters to, and that the marker this product shows on every screen stops being shown.',
    emptyNote: 'The agent can answer nothing until a dataset is bound. Nothing is filled in here in the meantime.',
    unreachable: 'The records server did not answer',
    unreachableNote:
      'No dataset list came back, so there is nothing to bind. The dataset that is bound stays bound — this screen not being able to list them changes nothing about what the node is running.',
    /** `available: false`: this Pod runs no records server at all. */
    noServer: 'This deployment runs no records server',
    noServerNote:
      'Its Pod has no records container to ask, so there is no dataset list and nothing to bind. That is a configuration of this deployment and not a fault — the sponsor and the laboratories of a cohort are each one of these.',
    /** The list is an operator's read (ADR-010 appendix), so a viewer has none. */
    listRole:
      'The dataset list is read by asking the records server, which is an operator’s. You are signed in as {role}, and what is bound is below.',
    boundTitle: 'Bound now',
    boundNone: 'No dataset is bound',
    /** The one dataset fact the records server answers and the entity set does not. */
    notes: 'Notes held',
    /**
     * The laboratory's row: its dataset has a reader, and it is not MCP.
     *
     * The screen used to call this state *Declared, not served* and withhold the
     * bind — which is the verdict it passed on all three laboratories' own
     * shipped binding, because a pseudonymous identifier set is read by the PSI
     * party inside the perimeter and the records server, which serves notes,
     * correctly never lists it (SUP-1246, SUP-1425).
     */
    identifierSet: 'Read for the intersection, not over MCP',
    identifierSetNote:
      'A pseudonymous identifier set: the node reads it inside the perimeter to intersect with a sponsor’s cohort, and the records server — which serves notes — does not list it. No note, count or range is ever answered from it, and no identifier in it leaves the perimeter.',
    identifiers: 'Pseudonyms held',
    declaredNotServed: 'Declared, not served',
    /**
     * Declared by the officer and held by neither reader of this deployment.
     *
     * It stays bindable, because the node's rule for the apply is the declaration
     * and nothing else: a screen that withheld the control here is a screen an
     * operator cannot get back from, and the binding that becomes unreachable is
     * the one their deployment shipped with (SUP-1425). So the row states the
     * consequence and leaves the decision where the node leaves it.
     */
    declaredNotServedNote:
      'The signed entity set declares this dataset and nothing in this deployment holds it — the records server serves no notes for it and the node loaded no identifier set from it. It can be bound: the engine has an entity to evaluate a request against, and the agent has nothing to count, so every session answers nothing until that changes.',
    unbind: 'Bind no dataset',
    unbindNote:
      'The agent then answers nothing until a dataset is bound again. Every receipt already written stays exactly as it is.',
  },

  /** The organization itself. */
  organization: {
    title: 'Organization',
    lede: 'Who runs this deployment, under which identity provider, with which key it signs, and what survives a restart.',
    name: 'Name',
    nameNote: 'The name every peer sees in a handshake and every receipt carries.',
    saveName: 'Apply the name',
    people: 'People and roles',
    peopleNote:
      'Roles come from {provider} and are granted and revoked there, not here. This list is what the node was told, and the role on your own token is the only thing any request is decided by.',
    peopleAdmin: 'Manage roles in {provider}',
    peopleAdminNote:
      'Granting the officer role is your organization’s own identity governance. This console records who used it; it does not decide who has it.',
    idp: 'Identity provider',
    issuer: 'Issuer',
    clientId: 'Client id',
    roleClaim: 'Role claim',
    idpEvidence: 'Its approved version',
    /**
     * What the node actually does with this pin, in the words the check was
     * built in (SUP-1422).
     *
     * It said "a replaced one is refused the way a replaced peer is" before the
     * node checked anything, which was the defect: the screen described a
     * comparison nobody ran. The sentence stays, because the comparison is now
     * run — and it gains the two facts that make it checkable, *when* the node
     * looks and *what* the receipt then carries.
     */
    idpEvidenceNote:
      'The provider runs in its own deployment with proof of its own, pinned like a peer’s. The node checks that proof before it reads a key from the provider and every time it reads its keys again, so a replaced one is refused the way a replaced peer is — and every change receipt carries the version the node saw, not the version it was told.',
    idpUnpinned: 'Not pinned',
    idpUnpinnedNote:
      'This organization has not pinned the provider’s own version, so a verify run prints “identity provider: not attested” beside every change it authorized. It is the one claim on this screen that is not proven.',
    idpNote:
      'Who may authorize a change is part of what the officer signed, so changing it is itself an officer change.',
    saveIdp: 'Apply the identity provider',
    key: 'Organization signing key',
    keyNote:
      'Generated inside the perimeter and never exported. The deployment’s own proof, observed by a peer over a pinned channel, is what binds it to this hardware.',
    keyKid: 'Key id',
    keySince: 'In use since',
    retired: 'Retired keys',
    retiredNote: 'Kept so that everything they signed still verifies. Nothing already signed is re-signed.',
    rotate: 'Rotate the key',
    rotateRole: 'Rotating the signing key is an officer’s. You are signed in as {role}.',
    rotateTitle: 'Rotate the signing key',
    rotateNote:
      'A new key is generated inside the perimeter, the succession is signed with both the old key and the new one, and everything from then on is signed with the new one. Nothing already signed stops verifying.',
    rotateConfirm: 'Rotate the key',
    rotateConfirmNote: 'Your node signs the succession with both keys and records it.',
    rotateCancel: 'Keep the key',
    /**
     * What a rotation does and does not invalidate, which is the question
     * somebody asks before they press it (SUP-1405 acceptance).
     *
     * Two lists rather than one paragraph, because the honest answer has a
     * surprising half: *nothing* is invalidated. A reader who expects a rotation
     * to lock something out is owed the sentence that says it does not, and the
     * one thing it does change — which key a peer reads out of `identity.json`
     * from now on — is the half they will actually notice.
     */
    rotateKeepsTitle: 'What it does not invalidate',
    rotateKeeps:
      'Every document the retired key signed keeps verifying, and nothing is re-signed: the retired public half stays in this node’s identity document and in its sealed state, and a verify run resolves a signer by key id across the current key and every retired one. No session, no agreement and no receipt is affected.',
    rotateChangesTitle: 'What it changes',
    rotateChanges:
      'Everything signed from then on carries the new key id, and the identity document a peer reads is rebuilt so that a peer observing this node binds the key that signs now. The succession is itself a generation of the chain, carrying both keys’ signatures — the new one proving possession, the old one proving that whoever held it authorized being succeeded.',
    rotateDone: 'The key was rotated',
    rotateDoneNote: 'Generation {generation}: {previous} is retired and {kid} signs from now on.',
    /** The succession that was recorded by this node, and the one that was not. */
    keyAnchored: 'From the pack',
    keyAnchoredNote:
      'No rotation put this key in use: it is the one this organization started with, and the chain begins at it.',
    /** Four-eyes approval (ADR-010 Q20) — served, and `false` until it is answered. */
    approvals: 'Approvals',
    approvalsOff: 'One officer',
    approvalsNote:
      'A change takes one officer’s authorization. A second officer per apply is designed and deliberately not built in this release, and the node serves this row saying so rather than leaving the question off the screen — a console with no approvals row at all would let a reader conclude that one officer is all this organization ever required, which is a claim nobody made.',
    approvalsFixed: 'Not changeable from here, at any role, in this release.',
    /** The scheduled export of §3.7, which is part of the `organization` section. */
    schedule: 'Scheduled export',
    scheduleNote:
      'A claim survives a Pod restart on the state volume. It does not survive a listing version move or a boot of the confidential VM, whose state disk the platform wipes — and a scheduled export is the only durability across those two.',
    scheduleOff: 'Off',
    scheduleDaily: 'Daily',
    scheduleWeekly: 'Weekly',
    schedulePrivate: 'Include the private store',
    schedulePrivateNote:
      'The private store holds the access tokens the receipts carry hashes of, and the names behind the subject hashes. An export that carries it is a decision an organization makes once, not per download.',
    saveSchedule: 'Apply the schedule',
    /** The officers list, which is informational and says so. */
    officers: 'Officers of this organization',
    officersNote:
      'Whose subject hashes appear in the ledger as having authorized a change. It grants nothing and removing one takes nothing away: authority comes from the role claim on a verified token, at the pointer the signed pack names, and from nothing on this screen.',
    officersEmpty: 'This organization lists no officers',
    officersEmptyNote:
      'A subject hash is something a token produced, and this organization’s pack was written before anybody had signed in — so the list starts empty and stays empty until the signed settings name somebody. This console reports the list; it does not write it, because a console that added people to it would be claiming to decide who may authorize a change.',
    officerUnnamed: 'No name in this deployment’s records',
    /**
     * The archive, and the way it comes back (ADR-010 §3.7, SUP-1429).
     *
     * Two downloads and not three. Until 0.2.1 this screen described *the signed
     * set*, *the receipts* and *the state archive* as three exports, against a
     * node that serves one route: the archive carries the chain, the receipts
     * bundle and the set of every generation in one JSON document, and the only
     * thing a second request changes is whether the private store travels with
     * it (`?includePrivate=true`).
     */
    exports: 'Export and import',
    exportsNote:
      'Everything this organization has applied, in one file, with every signature that covers it. The node produces it; this screen asks for it. It is the only durability across a listing version move and a boot of the confidential VM, so take one before a planned version move.',
    exportArchive: 'The state archive',
    exportArchiveNote:
      'Every generation this organization has applied, with its signatures and the chain between them, the public halves of the keys those signatures resolve against, the two published provenance documents and the ledger bundle as it is served. One JSON document, and what lets this organization come back on another deployment.',
    exportArchiveAction: 'Download the archive',
    exportPrivate: 'The archive with the private store',
    exportPrivateNote:
      'The same archive, and with it the access tokens the receipts carry hashes of and the names behind the subject hashes. No private key material is in either — a retired key checks what it signed and signs nothing ever again, so the public half is all an import needs.',
    exportPrivateAction: 'Download it with the private store',
    /**
     * Why the second download asks for a sign-in and the first does not — said
     * before the provider round-trip rather than after it.
     *
     * An export authorizes nothing, so the archive itself carries no step-up
     * (`@RequiresRole('officer')`, no `fresh`). The private store is a file of
     * bearer credentials, and the node refuses that one behind an authentication
     * older than ten minutes. An officer who met that as a bare refusal after
     * pressing a button would have no way of knowing the other button works.
     */
    exportPrivateStepUp:
      'That file carries the access tokens themselves, so the node asks an officer to have authenticated within the last ten minutes before it serves it. The archive above needs no such proof, and downloading it does not sign you out of anything.',
    exportRole: 'Downloading the archive is an officer’s. You are signed in as {role}.',
    importTitle: 'Import an archive',
    importNote:
      'An archive this organization produced, here or on a deployment of the same pack. The node holds every key to its own thumbprint, checks every record’s signature, walks both chains and loads every generation’s set the way a start does — all before anything is in force. The newest generation of each chain is then applied as a new generation here, and the archive’s signing keys are adopted as retired ones of this node.',
    importFile: 'Archive file',
    importFileNote: 'One JSON document, as the download above produced it.',
    /**
     * The file an officer chose, with its size (SUP-1446).
     *
     * The size is here because it is the one number that makes a refusal for size
     * legible: an archive grows by roughly 150 kB per applied generation, a
     * deployment caps the body it accepts, and an officer who met *this was
     * refused for its size* with no idea how large their file is would have
     * nothing to tell the operator who can raise the cap. Shown before the send
     * rather than only after the refusal, so it reads as a fact about the file.
     */
    importChosen: 'Ready to send: {name}, {size}.',
    importAction: 'Import this archive',
    importActionNote: 'Your node verifies the whole archive, then signs and records the generation it applies.',
    importRole: 'Importing an archive is an officer’s. You are signed in as {role}.',
    importStepUp:
      'The node asks an officer to have authenticated within the last ten minutes before it puts a boundary in force out of a file.',
    importSendingTitle: 'The node is verifying the archive',
    importSendingNote:
      'Every key to its own thumbprint, every record’s signature, every link of both chains, and every generation’s set through the loader a start uses. Nothing is in force until all of it has passed.',
    importDoneTitle: 'The archive is in force',
    importDoneNote:
      'Generation {generation} is what this node now runs under, taken from {source} at its generation {sourceGeneration}. The boundary in force, the peers and the history are what they were there, and the keys that archive was signed under are listed under the signing key above as retired.',
    /**
     * A file this console could not read, which is not a refusal of the node's.
     *
     * The uncheckable panel ends on *“this is the node’s own answer”*, and a
     * local parse failure said through it would be attributing a sentence to a
     * node that was never asked. Nothing left this container, and the panel says
     * whose answer it is.
     */
    importUnreadableTitle: 'This file is not an archive',
    importUnreadableNote:
      'An archive is one JSON document the node produced. Nothing was sent to the node, and this is this screen’s own answer rather than the node’s:',
    /**
     * What survives a restart, in one paragraph, on the screen (deliverable 6).
     *
     * It is on this page rather than in a runbook because the one question an
     * operator asks about an application that holds signed state is what happens
     * when the host reboots, and an answer they have to go and find is an answer
     * they will assume.
     */
    recoveryTitle: 'What survives a restart',
    recoveryNote:
      'Every generation this organization applies is written, sealed, to a volume of its own and verified back on the next start: a restart loads the newest generation and the chain behind it, and the boundary that was in force is in force again. The volume is sealed with a key that exists only inside the perimeter, so a host operator can destroy it but cannot rewrite it — and a destroyed one is why the state archive below exists. If the pack is ever re-signed with a different officer key, that pack wins: the node archives the old chain and starts again from it, which is the officer’s way back in when everything else is lost.',
  },

  /**
   * The open standards this product is built on, as a chip where each one acts.
   *
   * Denis asked on 2026-12-31 for the CEO's eight to be visible in the UI, "but
   * reasonably". Reasonably is the CTO's ruling and it is two things: **one
   * canonical place** — an Overview table with a live fact per row, which is
   * SUP-1387's to build — and **a contextual chip only where the standard
   * actually acts**, small, secondary, one per element, never in a headline. The
   * ten-second rule still wins: a chip is the last thing on its card a reader
   * should notice, and it should still be the thing that answers "what is this
   * built on" when they go looking.
   *
   * All eight are named here rather than the five this surface places, because
   * the set is the thing SUP-1387 reuses and a second list over there would
   * drift from this one. `what` is the tooltip and the accessible name — a chip
   * reading `RATS` with nothing behind it is an acronym, not a fact.
   */
  standards: {
    cedar: { label: 'Cedar', what: 'Cedar — the policy language each side’s engine evaluates the same request in' },
    rats: { label: 'IETF RATS', what: 'IETF RATS — the remote attestation this proof is checked under' },
    oauth: { label: 'OAuth 2.1 · OIDC', what: 'OAuth 2.1 and OpenID Connect — how your token was issued and checked' },
    otel: { label: 'OpenTelemetry', what: 'OpenTelemetry — the span format every receipt is written in' },
    mcp: { label: 'MCP', what: 'Model Context Protocol — how the agent asks the records server' },
    a2a: { label: 'A2A', what: 'A2A — the agent-to-agent protocol every envelope crosses on' },
    spiffe: { label: 'SPIFFE', what: 'SPIFFE — the workload identity each agent acts under' },
    guardrails: { label: 'NeMo Guardrails', what: 'NeMo Guardrails — the rails around the local agent’s model calls' },
  },

  /**
   * The page a person lands on, and the one canonical place the standards live.
   *
   * Denis asked (2026-12-31) that the standards this product is built on be
   * visible; the CTO fixed the shape — one table, plus the chip where each
   * standard acts, and nothing else. The chips are the sightings and this table
   * is the explanation: a reader who meets `Cedar` beside the rule and wants to
   * know what that means has one place to go, one click away in the nav.
   */
  overview: {
    title: 'This deployment',
    lede: 'What this node is running, under which rule, and who may ask it anything.',
    generation: 'Boundary in force',
    peers: 'Peers approved',
    sessions: 'Sessions recorded',
    evidence: 'Evidence digest',
    standardsTitle: 'Standards in this node',
    /**
     * The second sentence is about **this** release, and that is the point.
     *
     * It used to read *"Each links to where that standard does its work"*, which
     * was true of the approved frame — the fixture linked all eight — and false
     * of the page that ships, where four rows draw a dash because the console has
     * no screen for them yet (SUP-1381, SUP-1382). A false sentence in the one
     * place the product promises it is not making claims is the worst place to
     * have one (Design Engineer, 2026-12-31; wording decided by the CTO).
     */
    standardsLede:
      'Every row is a fact this node serves about itself, not a claim of this screen. Where this release already has the screen a standard acts on, the row links to it.',
    columns: {
      standard: 'Standard',
      what: 'What it does here',
      fact: 'In this node',
      where: 'Where it acts',
    },
    /** Where the node serves no fact. Never a default, never a dash alone. */
    unavailable: 'Not in this deployment',
    unavailableNote: 'The node serves no fact for it, so this screen shows none.',

    /**
     * The words around the node's own values, in the order each row reads them.
     *
     * Every one of these is a template over a value the node served
     * (`GET /internal/console/facts`, ADR-010 §9) and none of them is a value:
     * the node serves `tools: ['search_notes', …]` and this is where that
     * becomes `3 tools`, because a node that wrote the screen's words would be
     * a node whose measured image moves on a copy edit (SUP-1292) — and a word
     * this file cannot change is a word the Videographer cannot fix.
     *
     * The library names are spelled as the manifests spell them: a reader who
     * wants to check a version has the package name to check it against, which
     * is the whole difference between this table and a row of logos.
     */
    facts: {
      cedarEngine: '@cedar-policy/cedar-wasm {version}',
      cedarLanguage: 'Cedar language {version}',
      meaningHash: 'meaning hash {hash}',
      generation: 'generation {generation}',
      evidence: 'evidence {digest}',
      cloud: 'cloud {cloud}, API build {build}',
      /** Who last read this node's evidence and accepted it. Never this node itself. */
      lastObservedBy: 'last observed by {peer}, {ago}',
      /** The passport profile, by the token the node serves for it. */
      profiles: { 'task-bound-jwt-holder-of-key': 'Task-bound JWT, holder-of-key' },
      specification: 'compatible with {specification}',
      issuer: 'issuer {issuer}',
      client: 'client {client}',
      otelSdk: '@opentelemetry/sdk-trace-base {version}',
      receiptKey: 'receipt key {kid}',
      mcpSdk: '@modelcontextprotocol/sdk {version}',
      a2aSdk: '@a2a-js/sdk {version}',
      agentCard: 'Agent Card {version}',
      instance: 'instance {instance}',
      guardrailsLibrary: 'NeMo Guardrails {version}',
      guardrailsConfig: 'config {hash}',
    },
  },

  /**
   * Counted words for the consequence sentences.
   *
   * `2 open agreements` and `no open agreement` are both written out, because a
   * `0` on a confirmation screen is a reader doing arithmetic at the moment they
   * are deciding something (`closesLine`).
   */
  counts: {
    agreements: { none: 'no open agreement', one: '1 open agreement', many: '{n} open agreements' },
    sessions: { none: 'no run in flight', one: '1 running session', many: '{n} running sessions' },
    /** The standards table's own three, counted the same way (`standardFactsOf`). */
    tools: { none: 'no tool', one: '1 tool', many: '{n} tools' },
    receipts: { none: 'no receipt yet', one: '1 receipt', many: '{n} receipts' },
    schemas: { none: 'no message schema', one: '1 message schema', many: '{n} message schemas' },
  },

  /**
   * How long ago something the node timed happened.
   *
   * Coarse on purpose, and never a clock: the fact a reader needs from "last
   * observed by" is whether it was recently, and a minute-accurate age of
   * somebody else's observation is precision this screen cannot justify. The
   * node serves the instant and the surface computes the age of it — on the
   * server for the Overview, which renders there, and a node that served a
   * countdown instead would be serving a value stale the moment it was written
   * (`since`).
   */
  since: {
    now: 'just now',
    minutes: '{n} min ago',
    hours: '{n} h ago',
    days: '{n} d ago',
  },

  /**
   * While the node is answering.
   *
   * Never a spinner on its own: a spinner is a screen that could equally be
   * broken, and the whole claim of this product is that every value on it came
   * from somewhere. The pane says what it is waiting for and reserves the shape
   * of what is coming, so the page does not jump when the answer arrives.
   */
  loading: {
    boundary: 'Reading the boundary this node is running',
    facts: 'Asking the node what it is running',
    peers: 'Reading the approvals this node is running',
    note: 'The console holds no copy of any of this. Every value on these screens comes from the node.',
  },

  /** Where something happens that is deliberately not on this screen. */
  elsewhere: {
    roleTitle: 'Who may do this',
  },
} as const;
