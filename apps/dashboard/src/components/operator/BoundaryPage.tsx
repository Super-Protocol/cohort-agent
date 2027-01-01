import { BoundarySentence } from '@/components/console/BoundarySentence';
import { PolicySource } from '@/components/console/PolicySource';
import { Identifier } from '@/components/primitives/Identifier';
import { operator } from '@/copy/operator';
import { product } from '@/copy/product';
import { isChanged } from '@/lib/boundary-draft';
import { cn } from '@/lib/cn';
import { type BoundaryPreview, closesLine, type DraftSlot, type Identity, may, stepUpNeeded } from '@/lib/operator';
import { fill } from '@/lib/product/compose';
import type { BoundarySlot } from '@/lib/room';
import { Action, ActionLink, RoleNote, SigningNote } from './Action';
import { CedarPreview, HashChange, ValidationFailure } from './CedarPreview';
import { ConsoleMain, PageHead } from './ConsoleShell';
import { DraftSentence } from './DraftSentence';
import { SessionBanner, StepUpNote } from './SignedInAs';
import { StandardChip } from './StandardChip';

/**
 * The boundary page, through the one flow this release exists for: a sentence an
 * officer changes, and a node that signs the change inside the perimeter.
 *
 * ## The stages, and no two of them look alike
 *
 * `applied` — what the node is running and signed. `draft` — what this person has
 * typed, compiled by the node as they type and recorded by nobody. `review` —
 * the same compiled set with what applying it would do, beside it. `review` is
 * the stage the apply lives in; `invalid` — it compiled and the schema check
 * refused it. `signing` — the node is signing, inside the perimeter,
 * on this person's authorization. `signed` — it did, and here is the receipt.
 * `refused` — it did not, nothing changed, and here is why. `advanced` — the same
 * flow with the Cedar text as the thing being edited. `unrecognised` — the set
 * this node loaded is outside the shapes the sentence can describe (ADR-010 Q19),
 * so there is no sentence and nothing here will rewrite it.
 *
 * They are one component because they are one screen: the officer never leaves
 * the page the sentence is on, and the aside beside the sentence is the only
 * thing that changes under them — the signed Cedar while nothing is being
 * changed, the compiled diff from the moment something is.
 *
 * ## Why the confirmation is not a dialog
 *
 * The thing being confirmed is the diff. A modal that covers the diff to ask
 * "are you sure?" asks the question with the answer hidden behind it, and the
 * officer ends up pressing the button on the strength of having pressed the
 * previous one. So `review` is the page itself: the sentence as it will read, the
 * compiled set beside it, both hashes, what it closes for peers, who it will be
 * recorded as — and one filled button under all of it.
 *
 * ## Where the behaviour is, and why it is not here
 *
 * Every control takes its handler as a prop and this file holds no state at all.
 * The flow those handlers drive — compile the draft on the node, compare and swap
 * on the base hash, re-read the boundary a 409 says has moved — is in
 * `LiveBoundary`, because it is a conversation with the node and not a rendering
 * decision. A handler that is absent is a frame rather than a control: the
 * stories mount every stage with none, which is what keeps the design check a
 * check on what a reader sees (SUP-1400).
 */
export type BoundaryStage =
  | 'applied'
  | 'draft'
  | 'review'
  | 'invalid'
  | 'signing'
  | 'signed'
  | 'refused'
  | 'advanced'
  | 'unrecognised';

/** Why an apply came back without a signature. */
export type RefusalReason = 'expired' | 'stale' | 'failed';

export function BoundaryPage({
  identity,
  slots,
  draft,
  preview,
  source,
  appliedBy,
  appliedWhen,
  issuer,
  appliedHash,
  generation,
  anchored = false,
  cedarText,
  openSlot,
  stage = 'applied',
  refusal = 'expired',
  receiptSpanId,
  receiptHref,
  historyHref,
  editable = true,
  summaries,
  reason = '',
  signInHref,
  onEdit,
  onOpenSlot,
  onChoose,
  onSummary,
  onReason,
  onDiscard,
  onReview,
  onApply,
  onCancel,
  onBackToDraft,
  onReload,
  onAdvanced,
}: {
  identity: Identity;
  /** The applied sentence: what the node is running. */
  slots: readonly BoundarySlot[];
  /** The draft, for every stage that has one. */
  draft?: readonly DraftSlot[];
  /** What the node compiled out of the draft, and the hash it would have. */
  preview?: BoundaryPreview;
  /** The signed set, file by file, as the node loaded it. */
  source: readonly { file: string; text: string }[];
  /** The display name behind the applying generation's `actor.subject_hash`. */
  appliedBy: string;
  appliedWhen?: string;
  /** The identity provider that authorized it, by the pack's display name. */
  issuer?: string;
  appliedHash: string;
  generation: number;
  /** Generation 0: the set in the pack, signed out of band. */
  anchored?: boolean;
  /** The Cedar an advanced edit starts from. */
  cedarText?: string;
  openSlot?: string;
  stage?: BoundaryStage;
  refusal?: RefusalReason;
  receiptSpanId?: string;
  receiptHref?: string;
  historyHref?: string;
  /**
   * Whether this deployment applies a boundary change at all (ADR-010 Q19).
   *
   * `false` for a set the compiler cannot reproduce and for a node that keeps no
   * applied state — the node answers `editable: false` for both and does not say
   * which, so neither does the screen. It draws the sentence, the Cedar in full,
   * and how to change it: by editing the files and re-signing.
   */
  editable?: boolean;
  /** The rules whose reading the draft made stale, pre-filled from the set in force. */
  summaries?: readonly { id: string; text: string; stale?: boolean }[];
  /** The reason this change is being made, which the node records (§2.2). */
  reason?: string;
  /** Where to authenticate again: the step-up and an expired session (§6). */
  signInHref?: string;
  onEdit?: () => void;
  onOpenSlot?: (id: string | undefined) => void;
  onChoose?: (id: string, value: string) => void;
  onSummary?: (policyId: string, text: string) => void;
  onReason?: (reason: string) => void;
  onDiscard?: () => void;
  onReview?: () => void;
  onApply?: () => void;
  onCancel?: () => void;
  onBackToDraft?: () => void;
  onReload?: () => void;
  /** Show or hide the Cedar editor. Absent where no endpoint takes Cedar text. */
  onAdvanced?: (show: boolean) => void;
}) {
  const officer = may(identity.role, 'boundary.apply');
  const stepUp = stepUpNeeded(identity, 'boundary.apply');
  const copy = operator.boundary;
  const drafting = stage === 'draft' || stage === 'review' || stage === 'invalid' || stage === 'signing';
  const changed = draft !== undefined && isChanged(draft);
  /* The three stages where a set really is in force. Everything else is a draft
     of one, and the header may not say `Applied` over it (concept-gate note 1). */
  const inForce = stage === 'applied' || stage === 'signed' || stage === 'unrecognised';

  return (
    <div className="grid min-h-0 grid-cols-[minmax(0,1fr)_32rem]">
      <ConsoleMain>
        <SessionBanner identity={identity} {...(signInHref === undefined ? {} : { href: signInHref })} />

        <PageHead title={copy.title} lede={copy.lede}>
          {/* The chip is the stage, not a constant. A green `Applied` above a
              block reading `Draft — not signed, not recorded` put two states on
              one screen and one of them was untrue for the thing being edited. */}
          <span
            className={cn(
              'flex h-7 items-center rounded-full border px-2.5 text-xs font-semibold',
              inForce
                ? 'border-admitted-border bg-admitted-surface text-admitted'
                : 'border-border-strong bg-surface-2 text-foreground',
            )}
          >
            {copy.stageChip[stage] ?? copy.applied}
          </span>
          <span className="flex h-7 items-center rounded-full border border-border bg-surface-2 px-2.5 text-xs font-medium tabular-nums text-muted-foreground">
            {fill(inForce ? copy.generation : copy.changingGeneration, { generation })}
          </span>
          {/* The one control this console was missing. It is drawn for the role
              that has it and for no other; everybody else gets the sentence that
              says whose it is, under the sentence it is about (SUP-1344). */}
          {officer && editable && stage === 'applied' ? (
            <Action tone="quiet" onClick={onEdit}>
              {copy.edit}
            </Action>
          ) : null}
        </PageHead>

        {stage === 'unrecognised' ? (
          <UnrecognisedSet />
        ) : drafting ? (
          <DraftSentence
            slots={draft ?? []}
            openSlot={stage === 'draft' ? openSlot : undefined}
            {...(onOpenSlot === undefined ? {} : { onOpenSlot })}
            {...(onChoose === undefined ? {} : { onChoose })}
          />
        ) : stage === 'advanced' ? (
          <AdvancedEditor text={cedarText ?? ''} />
        ) : (
          <AppliedSentence slots={slots} appliedBy={appliedBy} when={appliedWhen} issuer={issuer} anchored={anchored} />
        )}

        {officer ? null : <RoleNote note={copy.editNote} role={identity.role} />}

        {/* A deployment that applies nothing through the console, with a sentence
            to read: the officer's control is not drawn and the way to change the
            set is named instead (ADR-010 Q19, SUP-1344). `unrecognised` has no
            sentence at all and says so in its own panel above. */}
        {officer && !editable && stage === 'applied' ? <ReadOnlySet /> : null}

        {officer && stepUp && stage !== 'applied' ? (
          <StepUpNote identity={identity} {...(signInHref === undefined ? {} : { href: signInHref })} />
        ) : null}

        {/* The readings this draft made stale, and only those: the node will not
            author one, so a change that leaves a summary naming the old value
            leaves it to the officer to say what the rule now reads as (§2.2). */}
        {stage === 'draft' && summaries !== undefined && summaries.some((rule) => rule.stale === true) ? (
          <Summaries rules={summaries} onSummary={onSummary} />
        ) : null}

        {stage === 'draft' ? (
          <div className="flex flex-wrap items-center gap-3">
            <Action tone="signing" disabled={!changed} onClick={onReview}>
              {copy.draftReview}
            </Action>
            <Action tone="quiet" onClick={onDiscard}>
              {copy.draftDiscard}
            </Action>
            {/* The Cedar editor is drawn where something takes Cedar text. The
                node's console surface takes a slot set and nothing else, so on a
                mounted screen there is no such endpoint and no such button
                (SUP-1344); the stage itself stays, as a story and for whatever
                endpoint answers it. */}
            {onAdvanced === undefined ? null : (
              <Action tone="quiet" onClick={() => onAdvanced(true)}>
                {copy.advanced.show}
              </Action>
            )}
            <p className="min-w-0 flex-1 text-sm text-muted-foreground">{copy.draftNote}</p>
          </div>
        ) : null}

        {stage === 'advanced' ? (
          <div className="flex flex-wrap items-center gap-3">
            <Action tone="signing" onClick={onReview}>
              {copy.advanced.validate}
            </Action>
            <Action tone="quiet" onClick={onAdvanced === undefined ? undefined : () => onAdvanced(false)}>
              {copy.advanced.hide}
            </Action>
            <p className="min-w-0 flex-1 text-sm text-muted-foreground">{copy.draftNote}</p>
          </div>
        ) : null}

        {stage === 'review' || stage === 'signing' ? (
          <ReviewAndSign
            identity={identity}
            preview={preview}
            signing={stage === 'signing'}
            blocked={stepUp}
            mayApply={officer}
            reason={reason}
            {...(onReason === undefined ? {} : { onReason })}
            {...(onApply === undefined ? {} : { onApply })}
            {...(onCancel === undefined ? {} : { onCancel })}
          />
        ) : null}

        {stage === 'invalid' ? (
          <>
            <ValidationFailure
              {...(preview?.validationMessage === undefined ? {} : { message: preview.validationMessage })}
              {...(preview?.validationField === undefined ? {} : { field: preview.validationField })}
            />
            <Action tone="quiet" className="self-start" onClick={onBackToDraft}>
              {copy.invalid.action}
            </Action>
          </>
        ) : null}

        {stage === 'signed' ? (
          <section className="rounded-xl border border-admitted-border bg-admitted-surface p-6">
            <h2 className="text-base font-semibold text-admitted">{copy.done.title}</h2>
            <p className="mt-2 max-w-[72ch] text-sm text-muted-foreground">{fill(copy.done.note, { generation })}</p>
            {receiptSpanId === undefined ? null : (
              <>
                <p className="mt-2 text-sm text-muted-foreground">{fill(copy.done.receipt, { span: receiptSpanId })}</p>
                {/* What that id resolves to, said where the id is (ADR-010 §5,
                    amended on SUP-1380 and again on SUP-1431): the receipt stays
                    in the published ledger across restarts, and the signed record
                    of the change on the state volume is what verify replays. */}
                <p className="mt-1.5 max-w-[84ch] text-sm leading-relaxed text-muted-foreground">
                  {copy.done.receiptNote}
                </p>
              </>
            )}
            <div className="mt-4 flex flex-wrap items-center gap-3">
              {receiptHref === undefined ? null : <ActionLink href={receiptHref}>{copy.done.openReceipt}</ActionLink>}
              {historyHref === undefined ? null : <ActionLink href={historyHref}>{copy.done.history}</ActionLink>}
            </div>
          </section>
        ) : null}

        {stage === 'refused' ? (
          <Refused
            reason={refusal}
            {...(onReload === undefined ? {} : { onReload })}
            {...(signInHref === undefined ? {} : { signInHref })}
          />
        ) : null}

        {/* The applied facts, and only where something is applied.
            Under `Draft — not signed`, a card headed `APPROVED BY · M. Halvorsen`
            reads as the draft's approval. While a draft is open the running set's
            hash is in the aside, under `Running now`, which is where a reader
            looking for it will be anyway. */}
        {drafting || stage === 'advanced' ? null : (
          <div className="grid grid-cols-2 gap-5 *:min-w-0">
            <div className="rounded-xl border border-border bg-surface-1 p-4">
              <p className="text-eyebrow font-semibold uppercase text-faint-foreground">{product.console.approvedBy}</p>
              <p className="mt-2 text-base font-semibold">{appliedBy}</p>
              <p className="mt-1.5 text-sm text-muted-foreground">{product.console.signatureNote}</p>
            </div>
            <div className="rounded-xl border border-border bg-surface-1 p-4">
              <p className="text-eyebrow font-semibold uppercase text-faint-foreground">
                {product.console.meaningHash}
              </p>
              <p className="mt-2">
                <Identifier value={appliedHash} kind="policyHash" />
              </p>
              <p className="mt-1.5 text-sm text-muted-foreground">{product.console.meaningHashNote}</p>
            </div>
          </div>
        )}
      </ConsoleMain>

      <aside className="flex min-h-0 flex-col gap-4 border-l border-border bg-surface-1 p-6">
        {preview === undefined || stage === 'applied' || stage === 'signed' || stage === 'unrecognised' ? (
          /* The chip rides above `PolicySource` rather than inside it: that
             component is the read-only console's, which ships today, and a
             standard chip on it would be a visible change to a screen nobody
             asked about. */
          <div className="flex min-h-0 flex-1 flex-col gap-2">
            <StandardChip id="cedar" className="self-start" />
            <PolicySource files={source} className="min-h-0 flex-1" />
          </div>
        ) : (
          <>
            <CedarPreview lines={preview.lines} className="min-h-0 flex-1" />
            <HashChange now={preview.hashNow} next={preview.hashNext} className="shrink-0" />
          </>
        )}
      </aside>
    </div>
  );
}

/**
 * The sentence the node is running, under the signature it is running under.
 *
 * The two lines beneath it are ADR-010 §2.6's wording, word for word: the node
 * signed it, on somebody's authorization, through a named issuer. Generation 0 is
 * the exception and says so — nobody applied it through this console; it is the
 * set the pack was mounted with.
 */
function AppliedSentence({
  slots,
  appliedBy,
  when,
  issuer,
  anchored,
  className,
}: {
  slots: readonly BoundarySlot[];
  appliedBy: string;
  when?: string;
  issuer?: string;
  anchored: boolean;
  className?: string;
}) {
  const copy = operator.boundary;
  return (
    <section className={cn('grid gap-2', className)}>
      <BoundarySentence slots={slots} editable={false} />
      <div className="grid gap-1 px-1 text-sm text-muted-foreground">
        {anchored ? (
          <p>{copy.anchored}</p>
        ) : (
          <>
            <p>
              {fill(copy.appliedBy, { who: appliedBy })}
              {when === undefined ? '' : ` · ${when}`}
            </p>
            {issuer === undefined ? null : <p>{fill(copy.authorizedThrough, { issuer })}</p>}
          </>
        )}
      </div>
    </section>
  );
}

/**
 * What the officer is about to apply, and the one button that makes the node sign.
 *
 * Five facts, in the order the question is asked: what it will say, what hash
 * peers will see, what that means for them, what it closes, and whose authority
 * the receipt will carry. The button is last because it is the answer, not the
 * question.
 *
 * `blocked` is a step-up: the control is still drawn, because the person may do
 * this and the node will accept it the moment they have re-authenticated — a note
 * above it says so, and disabling the button without one would be the dead
 * control again.
 */
function ReviewAndSign({
  identity,
  preview,
  signing,
  blocked,
  mayApply,
  reason,
  onReason,
  onApply,
  onCancel,
}: {
  identity: Identity;
  preview?: BoundaryPreview;
  signing: boolean;
  blocked: boolean;
  /**
   * Whether this role may apply at all (ADR-010 §1.4).
   *
   * The review is reached through a control drawn for the officer alone, so this
   * is belt and braces — and it is here because the one thing that reaches this
   * stage without that control is a URL. The node refuses either way; what this
   * stops is a screen offering a filled button the enforcement point will answer
   * 403 to, which is the dead control SUP-1344 removed with a role on it.
   */
  mayApply: boolean;
  reason: string;
  onReason?: (reason: string) => void;
  onApply?: () => void;
  onCancel?: () => void;
}) {
  const copy = operator.boundary;
  const review = copy.review;
  return (
    <section className="rounded-xl border border-primary-border bg-surface-1 p-6" aria-label={review.title}>
      <h2 className="text-xl leading-tight font-semibold">{signing ? copy.signing.title : review.title}</h2>
      {/* The consequence first, in the reading colour, with the node's own
          counts (`wouldClose`, ADR-010 appendix). Applying is not "a sentence
          changes": it closes what was agreed under the set running now and stops
          the runs under it, and that fact used to sit third and grey. */}
      <p className="mt-3 max-w-[84ch] text-base leading-relaxed">
        {closesLine(preview?.wouldClose, review.closesCounted, review.closesNothing)}
      </p>
      <p className="mt-2 max-w-[72ch] text-sm leading-relaxed text-muted-foreground">
        {signing ? copy.signing.note : review.note}
      </p>

      <dl className="mt-5 grid grid-cols-2 gap-5 *:min-w-0">
        <div>
          <dt className="text-eyebrow font-semibold uppercase text-faint-foreground">{review.peers}</dt>
          <dd className="mt-2 text-sm leading-relaxed text-muted-foreground">{review.peersNote}</dd>
        </div>
        <div>
          <dt className="text-eyebrow font-semibold uppercase text-faint-foreground">{review.closes}</dt>
          {/* The rule behind the count above: what "closed" means for a peer and
              for a run, which the numbers alone do not say. */}
          <dd className="mt-2 text-sm leading-relaxed text-muted-foreground">{review.closesNote}</dd>
        </div>
        <div className="col-span-2 border-t border-border pt-4">
          <dt className="text-eyebrow font-semibold uppercase text-faint-foreground">{review.recordedAs}</dt>
          <dd className="mt-2 text-sm">
            <span className="font-semibold">{identity.name}</span>
            <span className="text-muted-foreground">
              {' · '}
              {operator.roles[identity.role].label}
              {' · '}
              {fill(operator.header.via, { provider: identity.provider })}
            </span>
            <span className="mt-1.5 block max-w-[72ch] leading-relaxed text-muted-foreground">
              {review.recordedNote}
            </span>
          </dd>
        </div>
      </dl>

      {preview === undefined ? null : (
        <p className="mt-5 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-sm">
          <span className="text-muted-foreground">{review.hash}</span>
          <Identifier value={preview.hashNow} kind="policyHash" size="sm" tone="muted" />
          <span aria-hidden="true" className="text-faint-foreground">
            &rarr;
          </span>
          {preview.hashNext === undefined ? null : <Identifier value={preview.hashNext} kind="policyHash" size="sm" />}
        </p>
      )}

      {/* Why, which the node records and publishes a hash of (§2.2, §2.3). It is
          above the button because it is part of what is applied: the node refuses
          an apply without one, so a field below the control would be a control
          that refuses and a field nobody looked at. */}
      <div className="mt-5 border-t border-border pt-4">
        <label className="text-eyebrow font-semibold uppercase text-faint-foreground" htmlFor="apply-reason">
          {review.reason}
        </label>
        <input
          id="apply-reason"
          type="text"
          maxLength={500}
          value={reason}
          placeholder={review.reasonPlaceholder}
          onChange={onReason === undefined ? undefined : (event) => onReason(event.target.value)}
          readOnly={onReason === undefined || signing}
          className="mt-2.5 block h-10 w-full max-w-[64ch] rounded-[0.5625rem] border border-border-strong bg-surface-2 px-3 text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        />
        <p className="mt-2.5 max-w-[72ch] text-sm leading-relaxed text-muted-foreground">{review.reasonNote}</p>
      </div>

      <div className="mt-5 flex flex-wrap items-center gap-3">
        <Action
          tone="signing"
          size="lg"
          disabled={signing || blocked || !mayApply || (onApply !== undefined && reason.trim() === '')}
          aria-busy={signing || undefined}
          onClick={onApply}
        >
          {signing ? copy.signing.step : review.apply}
        </Action>
        {signing ? null : (
          <Action tone="quiet" onClick={onCancel}>
            {review.cancel}
          </Action>
        )}
      </div>
      <SigningNote className="mt-2.5">
        {onApply !== undefined && reason.trim() === '' ? review.reasonMissing : review.applyNote}
      </SigningNote>
    </section>
  );
}

/** The apply came back without a signature, and what is in force is what was. */
function Refused({
  reason,
  onReload,
  signInHref,
}: {
  reason: RefusalReason;
  onReload?: () => void;
  signInHref?: string;
}) {
  const refused = operator.boundary.refused;
  const expired = reason === 'expired';
  return (
    <section role="alert" className="rounded-xl border border-border-strong bg-surface-2 p-6">
      <h2 className="text-base font-semibold">{refused.title}</h2>
      <p className="mt-2 max-w-[72ch] text-sm text-muted-foreground">{refused.note}</p>
      <p className="mt-2 max-w-[72ch] text-sm text-muted-foreground">{refused[reason]}</p>
      {/* An expired sign-in is answered at the provider, which is a navigation;
          everything else is answered by re-reading what is in force. */}
      {expired && signInHref !== undefined ? (
        <ActionLink tone="signing" href={signInHref} className="mt-4">
          {refused.action}
        </ActionLink>
      ) : (
        <Action tone="signing" className="mt-4" onClick={onReload}>
          {expired ? refused.action : refused.reload}
        </Action>
      )}
    </section>
  );
}

/**
 * The readings this draft made stale, as fields the officer fills in.
 *
 * `@summary` is inside the Cedar AST and travels under the same meaning hash as
 * the rule it describes, so the node refuses to write one and refuses an apply
 * that leaves one out (`boundaryOf`). Nothing here rewrites one either: a console
 * that edited an officer's reading would be putting words under their own meaning
 * hash that they did not write. What it does is show the line that still names
 * the old value, beside the rule it belongs to, so the officer can say what the
 * rule now reads as before they apply it.
 */
function Summaries({
  rules,
  onSummary,
}: {
  rules: readonly { id: string; text: string; stale?: boolean }[];
  onSummary?: (policyId: string, text: string) => void;
}) {
  const copy = operator.boundary.summaries;
  return (
    <section className="rounded-xl border border-border bg-surface-1 p-6" aria-label={copy.title}>
      <h2 className="text-base font-semibold">{copy.title}</h2>
      <p className="mt-2 max-w-[84ch] text-sm leading-relaxed text-muted-foreground">{copy.note}</p>
      <div className="mt-4 grid gap-4">
        {rules
          .filter((rule) => rule.stale === true)
          .map((rule) => (
            <div key={rule.id}>
              <label
                className="text-eyebrow font-semibold uppercase text-faint-foreground"
                htmlFor={`summary-${rule.id}`}
              >
                {rule.id}
              </label>
              <input
                id={`summary-${rule.id}`}
                type="text"
                maxLength={400}
                value={rule.text}
                onChange={onSummary === undefined ? undefined : (event) => onSummary(rule.id, event.target.value)}
                readOnly={onSummary === undefined}
                className="mt-2 block h-10 w-full rounded-[0.5625rem] border border-border-strong bg-surface-2 px-3 text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
              />
            </div>
          ))}
      </div>
    </section>
  );
}

/**
 * A boundary this console does not apply changes to, with a sentence to read
 * (ADR-010 Q19).
 *
 * Two deployments reach it and the node's document does not tell them apart — a
 * set written outside the shapes the sentence has slots for, and a node keeping no
 * applied state at all — so this says what is true of both and names the way to
 * change either: edit the files, sign the set, deploy it with the pack.
 */
function ReadOnlySet() {
  const copy = operator.boundary.readOnly;
  const unrecognised = operator.boundary.unrecognised;
  return (
    <section className="rounded-xl border border-dashed border-border-strong bg-surface-2 p-6">
      <h2 className="text-base font-semibold">{copy.title}</h2>
      <p className="mt-2 max-w-[72ch] text-sm leading-relaxed text-muted-foreground">{copy.note}</p>
      <p className="mt-4 text-eyebrow font-semibold uppercase text-faint-foreground">{unrecognised.how}</p>
      <p className="mt-2 max-w-[72ch] text-sm leading-relaxed text-muted-foreground">{unrecognised.howNote}</p>
    </section>
  );
}

/**
 * The Cedar text, edited directly, through the same validation (deliverable 2).
 *
 * A `<textarea>` and nothing clever: it is the officer's own file, and a syntax
 * highlighter here would be a second opinion about a text the engine is the
 * authority on. It carries the mono face, the ligatures off and the wrapping the
 * read-only pane beside it has, so the two read as the same document.
 */
function AdvancedEditor({ text }: { text: string }) {
  const advanced = operator.boundary.advanced;
  return (
    <section className="rounded-xl border border-primary-border bg-surface-1">
      <div className="flex items-center gap-3 rounded-t-xl border-b border-primary-border bg-primary-surface px-6 py-3">
        <h2 className="text-sm font-semibold text-primary">{operator.boundary.draftTitle}</h2>
      </div>
      <div className="p-6">
        <label className="text-eyebrow font-semibold uppercase text-faint-foreground" htmlFor="advanced-cedar">
          {advanced.label}
        </label>
        <textarea
          id="advanced-cedar"
          rows={16}
          spellCheck={false}
          defaultValue={text}
          className="scroll-pane mt-2 block w-full resize-y rounded-lg border border-border bg-surface-2 p-3 font-mono text-xs leading-5 text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        />
        <p className="mt-3 max-w-[72ch] text-sm leading-relaxed text-muted-foreground">{advanced.note}</p>
      </div>
    </section>
  );
}

/**
 * A set outside the five shapes the sentence can describe (ADR-010 Q19).
 *
 * The answer the record proposed and this design takes: **shown read-only, never
 * silently rewritten**. A console that reshaped a hand-written rule into its own
 * template would produce a sentence that is true of a set nobody signed, which is
 * the one failure on this surface an auditor could not catch. So there is no
 * sentence, the Cedar beside it is the whole of what this screen knows, and the
 * way to change it is the way it was written.
 */
function UnrecognisedSet() {
  const copy = operator.boundary.unrecognised;
  return (
    <section className="rounded-xl border border-dashed border-border-strong bg-surface-2 p-6">
      <h2 className="text-base font-semibold">{copy.title}</h2>
      <p className="mt-2 max-w-[72ch] text-sm leading-relaxed text-muted-foreground">{copy.note}</p>
      <p className="mt-4 text-eyebrow font-semibold uppercase text-faint-foreground">{copy.how}</p>
      <p className="mt-2 max-w-[72ch] text-sm leading-relaxed text-muted-foreground">{copy.howNote}</p>
    </section>
  );
}
