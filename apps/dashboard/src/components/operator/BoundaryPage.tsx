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
        <SessionBanner identity={identity} />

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
          {officer && stage === 'applied' ? <Action tone="quiet">{copy.edit}</Action> : null}
        </PageHead>

        {stage === 'unrecognised' ? (
          <UnrecognisedSet />
        ) : drafting ? (
          <DraftSentence slots={draft ?? []} openSlot={stage === 'draft' ? openSlot : undefined} />
        ) : stage === 'advanced' ? (
          <AdvancedEditor text={cedarText ?? ''} />
        ) : (
          <AppliedSentence slots={slots} appliedBy={appliedBy} when={appliedWhen} issuer={issuer} anchored={anchored} />
        )}

        {officer ? null : <RoleNote note={copy.editNote} role={identity.role} />}

        {officer && stepUp && stage !== 'applied' ? <StepUpNote identity={identity} /> : null}

        {stage === 'draft' ? (
          <div className="flex flex-wrap items-center gap-3">
            <Action tone="signing" disabled={!changed}>
              {copy.draftReview}
            </Action>
            <Action tone="quiet">{copy.draftDiscard}</Action>
            <Action tone="quiet">{copy.advanced.show}</Action>
            <p className="min-w-0 flex-1 text-sm text-muted-foreground">{copy.draftNote}</p>
          </div>
        ) : null}

        {stage === 'advanced' ? (
          <div className="flex flex-wrap items-center gap-3">
            <Action tone="signing">{copy.advanced.validate}</Action>
            <Action tone="quiet">{copy.advanced.hide}</Action>
            <p className="min-w-0 flex-1 text-sm text-muted-foreground">{copy.draftNote}</p>
          </div>
        ) : null}

        {stage === 'review' || stage === 'signing' ? (
          <ReviewAndSign identity={identity} preview={preview} signing={stage === 'signing'} blocked={stepUp} />
        ) : null}

        {stage === 'invalid' ? (
          <>
            <ValidationFailure message={preview?.validationMessage} />
            <Action tone="quiet" className="self-start">
              {copy.invalid.action}
            </Action>
          </>
        ) : null}

        {stage === 'signed' ? (
          <section className="rounded-xl border border-admitted-border bg-admitted-surface p-6">
            <h2 className="text-base font-semibold text-admitted">{copy.done.title}</h2>
            <p className="mt-2 max-w-[72ch] text-sm text-muted-foreground">{fill(copy.done.note, { generation })}</p>
            {receiptSpanId === undefined ? null : (
              <p className="mt-2 text-sm text-muted-foreground">{fill(copy.done.receipt, { span: receiptSpanId })}</p>
            )}
            <div className="mt-4 flex flex-wrap items-center gap-3">
              {receiptHref === undefined ? null : <ActionLink href={receiptHref}>{copy.done.openReceipt}</ActionLink>}
              {historyHref === undefined ? null : <ActionLink href={historyHref}>{copy.done.history}</ActionLink>}
            </div>
          </section>
        ) : null}

        {stage === 'refused' ? <Refused reason={refusal} /> : null}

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
}: {
  identity: Identity;
  preview?: BoundaryPreview;
  signing: boolean;
  blocked: boolean;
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

      <div className="mt-5 flex flex-wrap items-center gap-3">
        <Action tone="signing" size="lg" disabled={signing || blocked} aria-busy={signing || undefined}>
          {signing ? copy.signing.step : review.apply}
        </Action>
        {signing ? null : <Action tone="quiet">{review.cancel}</Action>}
      </div>
      <SigningNote className="mt-2.5">{review.applyNote}</SigningNote>
    </section>
  );
}

/** The apply came back without a signature, and what is in force is what was. */
function Refused({ reason }: { reason: RefusalReason }) {
  const refused = operator.boundary.refused;
  return (
    <section role="alert" className="rounded-xl border border-border-strong bg-surface-2 p-6">
      <h2 className="text-base font-semibold">{refused.title}</h2>
      <p className="mt-2 max-w-[72ch] text-sm text-muted-foreground">{refused.note}</p>
      <p className="mt-2 max-w-[72ch] text-sm text-muted-foreground">{refused[reason]}</p>
      <Action tone="signing" className="mt-4">
        {reason === 'expired' ? refused.action : refused.reload}
      </Action>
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
