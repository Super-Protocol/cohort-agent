'use client';

import type { BoundaryApplied, ConsoleBoundary } from '@cohort-agent/schemas';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { product } from '@/copy/product';
import {
  appliedCedarOf,
  cedarDiffOf,
  draftOf,
  membersOf,
  rollbackSlotsOf,
  type SlotEdit,
  shownDraft,
  slotsAtOf,
  staleSummariesOf,
  summariesOf,
  toggledList,
} from '@/lib/boundary-draft';
import { type BoundaryPreview, type Identity, may } from '@/lib/operator';
import { boundarySlotsOf, formatMoment } from '@/lib/product/compose';
import { BoundaryPage, type BoundaryStage, type RefusalReason } from './BoundaryPage';
import { useWhoAmI } from './useWhoAmI';

/**
 * The boundary editor, on the node (ADR-010 §2, SUP-1400).
 *
 * `BoundaryPage` is the screen and holds no state; this is the conversation with
 * the node behind it. Three calls and nothing else: the boundary this node is
 * running, the set a draft compiles to, and the apply that makes the node sign.
 *
 * ## What is decided here and what is not
 *
 * Nothing on this screen is computed that the node would have had to sign. The
 * Cedar is the node's, compiled by the same compiler the apply uses; the meaning
 * hash is the node's; what the change would close is counted by the very store
 * that will close it; and whether this person may apply anything at all is the
 * node's answer to their token, which it gives again on the apply. What happens
 * here is the flow: which stage the screen is in, which base hash the screen was
 * drawn against, and what to do with each of the four answers a write can come
 * back as.
 *
 * ## The base generation, which is the whole of the safety
 *
 * Every preview and every apply carries `baseGeneration` — the generation of the
 * applied state the screen was drawn from, which is the number on the screen. The
 * node compares and swaps on it, so a draft composed against a boundary that has
 * since moved is a 409 with the generation in force, never a change applied on top
 * of somebody else's. The screen's answer to that 409 is to **re-read the
 * boundary** and say the screen moved; it does not retry, because the sentence the
 * officer was looking at is not the sentence that is running and retrying would
 * apply a change they were never shown.
 *
 * The generation and not the meaning hash, which this carried until SUP-1414: the
 * classes slot compiles into the entity set alone, so a narrowing of the catalogue
 * is a generation whose meaning hash did not move — and two screens drawn either
 * side of one looked identical to a hash-keyed guard.
 *
 * ## Why the preview runs on every change
 *
 * The compiled set is what is being applied, and the officer's reading of the
 * rules travels inside it (`@summary` is part of the Cedar AST). So the node
 * recompiles on every edit of either, debounced, and the aside is always the
 * answer to what is on screen — never to the edit before it.
 */
export function LiveBoundary({
  identity: initialIdentity,
  initial,
  rollbackTo,
  historyHref,
}: {
  /** Who is signed in, as the node read the token on the server render. */
  identity: Identity;
  /** The boundary this node is running, read on the server with the same token. */
  initial: ConsoleBoundary;
  /** `?rollback=<generation>`: open that generation's sentence as a draft. */
  rollbackTo?: number;
  historyHref?: string;
}) {
  /* The server read `whoami` once; this keeps the two numbers that move —
     how long the session has left and how long ago this person actually
     authenticated, which is what the node re-checks before it signs (§6). The
     server's answer stands while the first browser read is in flight, so the
     screen never opens on a missing identity. */
  const live = useWhoAmI();
  const identity = live !== null && 'identity' in live ? live.identity : initialIdentity;

  const [boundary, setBoundary] = useState<ConsoleBoundary>(initial);
  const [summaries, setSummaries] = useState<Record<string, string>>(() => summariesOf(initial.policy.rules));
  /* A rollback opens a draft, and a draft is an officer's: the control that
     leads here is drawn for that role alone, and a URL is not a role. The node
     refuses the apply either way — it is the enforcement point — but a viewer who
     reached the editor by typing `?rollback=0` would be looking at a screen whose
     every control the node will answer 403 to, which is the dead control
     SUP-1344 removed with a role on it. */
  const rollback = may(initialIdentity.role, 'boundary.apply') ? rollbackTo : undefined;
  const [changes, setChanges] = useState<Record<string, string>>(() => rollbackChanges(initial, rollback));
  const [stage, setStage] = useState<BoundaryStage>(() => openingStage(initial, rollback));
  const [openSlot, setOpenSlot] = useState<string | undefined>(undefined);
  const [preview, setPreview] = useState<BoundaryPreview | undefined>(undefined);
  const [reason, setReason] = useState('');
  const [refusal, setRefusal] = useState<RefusalReason>('failed');
  const [applied, setApplied] = useState<BoundaryApplied | undefined>(undefined);

  const edits = useMemo(() => slotEditsOf(boundary), [boundary]);
  const draft = useMemo(() => draftOf(boundary.slots, changes, edits), [boundary.slots, changes, edits]);
  const stale = useMemo(() => staleSummariesOf(boundary.policy.rules, draft), [boundary.policy.rules, draft]);
  const drafting = stage === 'draft' || stage === 'review' || stage === 'invalid';

  /** The boundary as it is now, which is the answer to anything that moved. */
  const reload = useCallback(async (): Promise<ConsoleBoundary | undefined> => {
    const response = await fetch('/api/console/boundary', { cache: 'no-store' });
    if (!response.ok) return undefined;
    const next = (await response.json()) as ConsoleBoundary;
    /* The same boundary is the same object. `observedAt` moves on every read, so
       a re-read that found nothing new would otherwise be a new document, a new
       draft, a new preview and another re-read — a loop at the debounce interval
       on any node that keeps refusing. What decides "the same" is what the screen
       is drawn from: the generation, its meaning hash, and whether it is editable. */
    setBoundary((before) =>
      before.generation === next.generation &&
      before.policy.hash === next.policy.hash &&
      before.editable === next.editable
        ? before
        : next,
    );
    // The readings belong to the set they were parsed off: a boundary that moved
    // has its own, and keeping the old ones would carry a line the officer wrote
    // about a rule that is no longer there.
    setSummaries(summariesOf(next.policy.rules));
    return next;
  }, []);

  /* The node's answer to what is on screen, debounced. A keystroke in the floor
     is a request, so it is not sent until the typing stops; the answer that
     arrives for a draft that has since moved on is dropped, which is what the
     counter is for. */
  const asked = useRef(0);
  /* The generation this screen was drawn from, which every write compares against.
     `undefined` is a node with no applied state at all — a `0.1.x` node, which
     `openingStage` opens read-only — and there is nothing for a draft to be
     composed against there, so no preview and no apply is sent. */
  const baseGeneration = boundary.generation;
  useEffect(() => {
    if (!drafting || baseGeneration === undefined) return;
    asked.current += 1;
    const mine = asked.current;
    const timer = setTimeout(() => {
      void (async () => {
        const answer = await previewOf({
          slots: draft,
          summaries,
          baseGeneration,
          applied: appliedCedarOf(boundary.source),
        });
        if (asked.current !== mine) return;
        if (answer.kind === 'ok') {
          setPreview(answer.preview);
          return;
        }
        if (answer.kind === 'uncheckable') {
          setPreview((before) => failedPreview(before, boundary.policy.hash, answer.reason, answer.field));
          setStage('invalid');
          return;
        }
        if (answer.kind === 'stale') {
          /* The base this screen was drawn against is not the boundary in force.
             Say the screen moved, then read what is running — never retry, because
             the sentence the officer is looking at is not the one running and
             retrying would compile a change against somebody else's set.

             The stage is set **before** the re-read, and that order is the whole
             of it: leaving the drafting stages is what stops this effect, so by
             the time `reload` replaces the boundary there is no later tick of this
             preview to race (CTO review of PR #104). Re-reading first would have
             worked only for as long as the two landed in one React batch — and a
             render slipping between them would have moved `asked.current` and
             returned here before anything said the screen had moved. */
          setRefusal('stale');
          setStage('refused');
          await reload();
          return;
        }
        if (answer.kind === 'role') {
          /* The node will not let this person compile a change at all, so there
             is no draft to be in: the page without the control on it, with the
             sentence saying whose the control is, is the screen for that (§1.4). */
          setChanges({});
          setPreview(undefined);
          setStage('applied');
          return;
        }
        /* Anything else is about the node or about the person rather than about
           this draft — it did not answer, or it no longer accepts this token. The
           draft is left exactly as it is and nothing is re-read: a preview runs on
           every keystroke, and a screen that answered an unreachable node by
           asking it something else would ask it twice as often. The officer meets
           the same refusal on the apply, which is the step that reads what is in
           force and says what happened. */
      })();
    }, PREVIEW_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [drafting, draft, summaries, baseGeneration, boundary.policy.hash, boundary.source, reload]);

  const apply = useCallback(async () => {
    /* A node with no applied state has no generation to compare against and no
       control that reaches here (`openingStage` opens it read-only). Said rather
       than coerced to 0, which would send an apply against generation 0 of a
       deployment that has one. */
    if (baseGeneration === undefined) return;
    setStage('signing');
    const answer = await applyOf({ slots: draft, summaries, baseGeneration, reason });
    if (answer.kind === 'ok') {
      setApplied(answer.applied);
      setChanges({});
      setReason('');
      await reload();
      setStage('signed');
      return;
    }
    if (answer.kind === 'uncheckable') {
      setPreview((before) => failedPreview(before, boundary.policy.hash, answer.reason, answer.field));
      setStage('invalid');
      return;
    }
    /* Nothing was applied, or the answer was lost on the way back — and the only
       honest next step for either is to read what is in force. A retried apply is
       answered by the node with the generation it already applied, so a lost
       answer does not become a second change (§6, replay). */
    if (answer.kind === 'role') {
      setChanges({});
      setPreview(undefined);
      setStage('applied');
      return;
    }
    await reload();
    setRefusal(answer.kind === 'stale' ? 'stale' : answer.kind === 'unauthorized' ? 'expired' : 'failed');
    setStage('refused');
  }, [draft, summaries, baseGeneration, boundary.policy.hash, reason, reload]);

  const newest = boundary.history?.[0];
  const generation = stage === 'signed' && applied !== undefined ? applied.generation : (boundary.generation ?? 0);
  const editable = boundary.editable !== false;
  const signInHref = `/auth/login?prompt=login&next=${encodeURIComponent('/console')}`;

  return (
    <BoundaryPage
      identity={identity}
      slots={boundarySlotsOf(boundary.slots)}
      draft={shownDraft(draft, (id) => product.console.slotNouns[id])}
      {...(preview === undefined ? {} : { preview })}
      source={boundary.source}
      appliedBy={boundary.appliedBy ?? shortSubject(newest?.actor?.subjectHash) ?? boundary.policy.signerKid}
      {...(newest === undefined ? {} : { appliedWhen: formatMoment(newest.at) })}
      {...(newest?.actor === undefined ? {} : { issuer: identity.provider })}
      appliedHash={boundary.policy.hash}
      generation={generation}
      anchored={newest !== undefined && newest.actor === undefined}
      editable={editable}
      stage={stage}
      refusal={refusal}
      {...(openSlot === undefined ? {} : { openSlot })}
      summaries={boundary.policy.rules.map((rule) => ({
        id: rule.id,
        text: summaries[rule.id] ?? rule.text,
        ...(stale.includes(rule.id) ? { stale: true } : {}),
      }))}
      reason={reason}
      signInHref={signInHref}
      {...(applied === undefined ? {} : { receiptSpanId: applied.receiptSpanId })}
      {...(historyHref === undefined ? {} : { historyHref })}
      onEdit={() => {
        setPreview(undefined);
        setStage('draft');
      }}
      onOpenSlot={setOpenSlot}
      onChoose={(id, value) => {
        setChanges((before) => ({ ...before, [id]: chosenValueOf(draft, id, value) }));
      }}
      onSummary={(policyId, text) => setSummaries((before) => ({ ...before, [policyId]: text }))}
      onReason={setReason}
      onDiscard={() => {
        setChanges({});
        setSummaries(summariesOf(boundary.policy.rules));
        setOpenSlot(undefined);
        setPreview(undefined);
        setStage('applied');
      }}
      onReview={() => setStage('review')}
      onApply={() => void apply()}
      onCancel={() => setStage('draft')}
      onBackToDraft={() => setStage('draft')}
      onReload={() => {
        void (async () => {
          await reload();
          setChanges({});
          setPreview(undefined);
          setStage('applied');
        })();
      }}
    />
  );
}

/**
 * How long a keystroke waits before it becomes a request to the node.
 *
 * The floor is typed, so `2` on the way to `25` is a draft that exists for a
 * fifth of a second and compiles to a boundary nobody means. Long enough that
 * typing a two-digit number is one request, short enough that the aside answers
 * while a person is still looking at the slot they changed.
 */
const PREVIEW_DEBOUNCE_MS = 300;

/**
 * Which slots of this sentence can be changed, and how.
 *
 * Two, and each for a reason that is about a document rather than about a screen:
 *
 * - **the attribute classes**, chosen from the catalogue the officer signed. The
 *   node holds the shape the console edits within to the *anchor's* — "the class
 *   catalogue the sentence may widen back into is the one in the pack", so
 *   narrowing and widening again is lossless — and the catalogue is what
 *   generation 0's own sentence says, walked back through the moves the node
 *   recorded (`slotsAtOf`). Where that walk cannot be completed the choices are
 *   the classes in force, which is narrowing only: the node refuses a class the
 *   signed entity set does not declare by name, and that refusal is what the
 *   screen then shows.
 * - **the smallest group**, typed. No document bounds it ({@link DraftSlot.number}).
 *
 * Everything else the sentence has is drawn as a word. The two output kinds carry
 * their own id as their value, so there is nothing to choose between; the two
 * `forbid` slots carry a context attribute, and a boundary that stops forbidding
 * something is a set the officer writes and signs out of band, not a slot a
 * console drops (`boundaryOf` refuses it by name).
 */
function slotEditsOf(boundary: ConsoleBoundary): Record<string, SlotEdit> {
  const edits: Record<string, SlotEdit> = {};
  const inForce = boundary.slots.find((slot) => slot.id === 'classes');
  if (inForce !== undefined) {
    const anchor = slotsAtOf(boundary.slots, boundary.history ?? [], 0)?.find((slot) => slot.id === 'classes');
    edits.classes = { choices: membersOf(anchor?.value ?? inForce.value), list: true };
  }
  if (boundary.slots.some((slot) => slot.id === 'minimum')) edits.minimum = { number: true };
  return edits;
}

/** A choice on a list slot adds or drops a member; on any other it is the value. */
function chosenValueOf(
  draft: readonly { id: string; value: string; list?: boolean; choices?: readonly string[] }[],
  id: string,
  value: string,
): string {
  const slot = draft.find((candidate) => candidate.id === id);
  if (slot?.list !== true) return value;
  return toggledList(slot.value, value, slot.choices ?? []);
}

/**
 * The sentence this screen opens on, where a rollback asked for an earlier one.
 *
 * A rollback **is an apply**: the officer lands on the editor with that
 * generation's sentence in the draft, reviews the diff and the hash against the
 * set running now, and applies it under a new signature and a new receipt
 * (ADR-010 §2.6). History is never rewound, and nothing here applies anything on
 * its own.
 */
function rollbackChanges(boundary: ConsoleBoundary, generation: number | undefined): Record<string, string> {
  if (generation === undefined) return {};
  const slots = rollbackSlotsOf(boundary.slots, boundary.history ?? [], generation);
  if (slots === undefined) return {};
  return Object.fromEntries(slots.map((slot) => [slot.id, slot.value]));
}

function openingStage(boundary: ConsoleBoundary, generation: number | undefined): BoundaryStage {
  if (boundary.slots.length === 0) return 'unrecognised';
  if (generation === undefined || boundary.editable === false) return 'applied';
  return rollbackSlotsOf(boundary.slots, boundary.history ?? [], generation) === undefined ? 'applied' : 'draft';
}

/** What a preview came back as, by what the screen has to do about it. */
type PreviewAnswer = { kind: 'ok'; preview: BoundaryPreview } | Exclude<Written, { kind: 'ok' }>;

async function previewOf(args: {
  slots: readonly { id: string; value: string; effect: 'permit' | 'forbid'; source: string }[];
  summaries: Record<string, string>;
  baseGeneration: number;
  /** The boundary file in force, which the compiled one is marked against. */
  applied: string;
}): Promise<PreviewAnswer> {
  const answer = await post('/api/console/boundary/preview', {
    slots: args.slots.map(wireSlot),
    summaries: args.summaries,
    baseGeneration: args.baseGeneration,
  });
  if (answer.kind !== 'ok') return answer;
  const previewed = answer.body as {
    lines: string[];
    policyHash: string;
    basePolicyHash: string;
    wouldClose: { agreements: number; sessions: number };
  };
  return {
    kind: 'ok',
    preview: {
      // The node compiled both texts; this marks the difference between them,
      // which is presentation and not a second opinion about either.
      lines: cedarDiffOf(args.applied, previewed.lines.join('\n')),
      // The node's own reading of what is in force at the generation it compared
      // against, rather than this screen's copy of it: one answer, one hash.
      hashNow: previewed.basePolicyHash,
      hashNext: previewed.policyHash,
      validation: 'ok',
      wouldClose: previewed.wouldClose,
    },
  };
}

type ApplyAnswer = { kind: 'ok'; applied: BoundaryApplied } | Exclude<Written, { kind: 'ok' }>;

/**
 * What a write to a console route came back as, by what the screen does about it.
 *
 * `role` and `unauthorized` are both a 403, and they are two different facts: the
 * node accepted this person and will not let them do this, against the node no
 * longer accepting their token at all. The relay keeps the node's own `reason`
 * for exactly this (`stale-auth` is the second, and is what the officer's step-up
 * answers), and collapsing the two would tell somebody their sign-in had expired
 * about a sign-in that is working.
 */
type Written =
  | { kind: 'ok'; body: unknown }
  | { kind: 'uncheckable'; reason?: string; field?: string }
  | { kind: 'stale' }
  | { kind: 'role' }
  | { kind: 'unauthorized' }
  | { kind: 'unavailable' };

async function applyOf(args: {
  slots: readonly { id: string; value: string; effect: 'permit' | 'forbid'; source: string }[];
  summaries: Record<string, string>;
  baseGeneration: number;
  reason: string;
}): Promise<ApplyAnswer> {
  const answer = await post('/api/console/boundary/apply', {
    slots: args.slots.map(wireSlot),
    summaries: args.summaries,
    baseGeneration: args.baseGeneration,
    reason: args.reason,
  });
  if (answer.kind !== 'ok') return answer;
  return { kind: 'ok', applied: answer.body as BoundaryApplied };
}

/**
 * The slot as the node's own document has it.
 *
 * The draft carries three things the wire does not — whether it moved, what it
 * moved from, and what it may be changed to — and `boundaryApplySchema` is
 * `.strict()`, so a body with any of them in it is a 400 before anything is
 * compiled. The four fields that travel are the four the node served.
 */
function wireSlot(slot: { id: string; value: string; effect: 'permit' | 'forbid'; source: string }): {
  id: string;
  value: string;
  effect: 'permit' | 'forbid';
  source: string;
} {
  return { id: slot.id, value: slot.value, effect: slot.effect, source: slot.source };
}

/** One write to a console route, with the node's own refusal kept whole. */
async function post(path: string, body: unknown): Promise<Written> {
  let response: Response;
  try {
    response = await fetch(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      cache: 'no-store',
    });
  } catch {
    return { kind: 'unavailable' };
  }
  if (response.ok) return { kind: 'ok', body: await response.json() };

  const refused = (await response.json().catch(() => ({}))) as { status?: string; reason?: string; field?: string };
  if (response.status === 409) return { kind: 'stale' };
  if (response.status === 422 || response.status === 400) {
    return {
      kind: 'uncheckable',
      ...(refused.reason === undefined ? {} : { reason: refused.reason }),
      ...(refused.field === undefined ? {} : { field: refused.field }),
    };
  }
  /* A 403 the node gave because of the **role** is not an expired sign-in: it
     accepted this token and will not let this person do this. The one that reads
     as expired is `stale-auth`, which is the officer's step-up (§6) and which
     `refused.expired` is written for. */
  if (response.status === 403 && refused.reason === 'role') return { kind: 'role' };
  if (response.status === 401 || response.status === 403) return { kind: 'unauthorized' };
  return { kind: 'unavailable' };
}

/**
 * The preview with the node's refusal on it, keeping the text that was compiled.
 *
 * The diff pane is not emptied: the officer is looking at a set that compiled a
 * moment ago and the one thing that changed is that this version of it did not
 * pass. What *is* dropped is `hashNext` — the node computes the hash after it
 * validates (§2.2), so a number there would be one no peer will ever see.
 */
function failedPreview(
  before: BoundaryPreview | undefined,
  hashNow: string,
  message?: string,
  field?: string,
): BoundaryPreview {
  const { hashNext: _dropped, ...kept } = before ?? { lines: [], hashNow, validation: 'failed' as const };
  return {
    ...kept,
    hashNow,
    validation: 'failed',
    ...(message === undefined ? {} : { validationMessage: message }),
    ...(field === undefined ? {} : { validationField: field }),
  };
}

/**
 * The twelve characters of a subject hash, where this deployment has no name for
 * it.
 *
 * `appliedBy` comes from the node's private store (§3.3) and a deployment that
 * has lost it — a restore, a state volume this process did not write — has the
 * published half and no name. The hash is what the receipt actually carries, so
 * the screen shows that rather than inventing somebody.
 */
function shortSubject(subjectHash: string | undefined): string | undefined {
  if (subjectHash === undefined) return undefined;
  const value = subjectHash.startsWith('sha256/') ? subjectHash.slice('sha256/'.length) : subjectHash;
  return value.slice(0, 12);
}
