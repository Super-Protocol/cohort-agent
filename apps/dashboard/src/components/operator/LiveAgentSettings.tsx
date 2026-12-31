'use client';

import type { ConsoleSettings, SettingsSection } from '@cohort-agent/schemas';
import { useCallback, useMemo, useState } from 'react';

import { applySection, readSettings, refusalOf } from '@/lib/console-client';
import type { EndpointSettings, Identity, SamplingSettings } from '@/lib/operator';
import { agentSettingsOf, endpointBody, samplingBody } from '@/lib/settings-draft';
import { AgentSettingsPage } from './AgentSettings';
import type { SectionState } from './SettingsControl';
import { useWhoAmI } from './useWhoAmI';

/**
 * The agent settings, on the node (ADR-010 §5.2, SUP-1405).
 *
 * `AgentSettingsPage` is the screen and holds no state; this is the conversation
 * with the node behind it. Two writes and one re-read, and nothing on the screen
 * is computed that the node would have had to sign.
 *
 * ## The generation is the compare-and-swap, and it is shared
 *
 * Every apply carries `baseGeneration` — the generation the screen was drawn
 * against — and the node compares and swaps on it. That counter is **one counter
 * for the whole organization**: a boundary apply, a peers apply and a settings
 * apply all move it (§3.3), so a settings screen drawn before somebody else's
 * boundary change is stale and the node says so with 409 `stale-generation`. The
 * screen's answer is to **re-read the settings** and say the screen moved; it does
 * not retry, because what the person was looking at is not what is in force and
 * retrying would apply a change against a document they were never shown.
 *
 * ## Two sections, two states
 *
 * The endpoint and the sampling are two sections with two owners and two applies,
 * so each keeps its own stage, its own reason and its own refusal. An operator
 * who is refused on the sampling must not see the endpoint card claim a receipt,
 * and an officer who applied the endpoint must not have the sampling card go
 * quiet about a draft still in it.
 */
export function LiveAgentSettings({
  identity: initialIdentity,
  initial,
  signInHref,
}: {
  /** Who is signed in, as the node read the token on the server render. */
  identity: Identity;
  /** The settings this node is running, read on the server with the same token. */
  initial: ConsoleSettings;
  signInHref: string;
}) {
  /* The server read `whoami` once; this keeps the two numbers that move — how
     long the session has left and how long ago this person actually
     authenticated, which is what the node re-checks before it signs an officer
     section (§6). The server's answer stands while the first browser read is in
     flight, so the screen never opens on a missing identity. */
  const live = useWhoAmI();
  const identity = live !== null && 'identity' in live ? live.identity : initialIdentity;

  const [page, setPage] = useState<ConsoleSettings>(initial);
  const applied = useMemo(() => agentSettingsOf(page.settings), [page.settings]);
  const [endpoint, setEndpoint] = useState<EndpointSettings | undefined>(undefined);
  const [sampling, setSampling] = useState<SamplingSettings | undefined>(undefined);
  const [endpointState, setEndpointState] = useState<SectionState>({});
  const [samplingState, setSamplingState] = useState<SectionState>({});

  /** The settings as they are now, which is the answer to anything that moved. */
  const reload = useCallback(async (): Promise<ConsoleSettings | undefined> => {
    const next = await readSettings();
    if (next === undefined) return undefined;
    /* The same document is the same object. `observedAt` moves on every read, so
       a re-read that found nothing new would otherwise be a new document and a
       new draft. What decides "the same" is what the screen is drawn from: the
       generation and whether anything is editable at all. */
    setPage((before) => (before.generation === next.generation && before.editable === next.editable ? before : next));
    return next;
  }, []);

  /**
   * One section applied, with the node's answer turned into this card's state.
   *
   * The draft is dropped only on a 200 and on a role refusal: on the first
   * because the document now says what it said, and on the second because there
   * is nothing for this person to be drafting. A 409 and a 422 keep it — the
   * person is going to change one field and try again, and a screen that emptied
   * the fields under them would be the refusal costing them the work twice.
   */
  const apply = useCallback(
    async (
      section: SettingsSection,
      value: unknown,
      state: SectionState,
      set: (next: SectionState) => void,
      clearDraft: () => void,
    ): Promise<void> => {
      set({ ...state, stage: 'signing' });
      const answer = await applySection({
        section,
        value,
        baseGeneration: page.generation,
        reason: state.reason ?? '',
      });
      if (answer.kind === 'ok') {
        const body = answer.body as { generation: number; receiptSpanId: string };
        clearDraft();
        await reload();
        set({ stage: 'signed', generation: body.generation, receiptSpanId: body.receiptSpanId });
        return;
      }
      if (answer.kind === 'role') {
        clearDraft();
        set({ stage: 'refused', refusal: refusalOf(answer) });
        return;
      }
      /* Nothing was applied, or the answer was lost on the way back — and the only
         honest next step for either is to read what is in force. A retried apply
         is answered by the node with the generation it already applied, so a lost
         answer does not become a second change (§6, replay).

         A `stale-auth` refusal is **not** one of those: the node answered, nothing
         was applied and nothing could have landed, so there is nothing to read
         back and the draft is kept for the officer to apply again once they have
         authenticated (CTO review of PR #110). */
      if (answer.kind === 'stale' || answer.kind === 'unavailable') {
        await reload();
      }
      set({ ...state, stage: 'refused', refusal: refusalOf(answer) });
    },
    [page.generation, reload],
  );

  const reloadAll = useCallback(() => {
    void (async () => {
      await reload();
      setEndpoint(undefined);
      setSampling(undefined);
      setEndpointState({});
      setSamplingState({});
    })();
  }, [reload]);

  return (
    <AgentSettingsPage
      identity={identity}
      settings={applied}
      editableBy={page.editableBy}
      editable={page.editable}
      {...(endpoint === undefined ? {} : { endpointDraft: endpoint })}
      {...(sampling === undefined ? {} : { samplingDraft: sampling })}
      endpointState={endpointState}
      samplingState={samplingState}
      signInHref={signInHref}
      onEndpointField={(field, value) => {
        setEndpointState((before) => ({ ...before, stage: 'read' }));
        setEndpoint((before) => ({ ...(before ?? (applied.endpoint as EndpointSettings)), [field]: value }));
      }}
      onSamplingField={(field, value) => {
        setSamplingState((before) => ({ ...before, stage: 'read' }));
        setSampling((before) => ({ ...(before ?? (applied.sampling as SamplingSettings)), [field]: value }));
      }}
      onEndpointReason={(text) => setEndpointState((before) => ({ ...before, reason: text }))}
      onSamplingReason={(text) => setSamplingState((before) => ({ ...before, reason: text }))}
      onApplyEndpoint={() => {
        if (endpoint === undefined) return;
        void apply('model.endpoint', endpointBody(endpoint), endpointState, setEndpointState, () =>
          setEndpoint(undefined),
        );
      }}
      onApplySampling={() => {
        if (sampling === undefined) return;
        void apply('model.sampling', samplingBody(sampling), samplingState, setSamplingState, () =>
          setSampling(undefined),
        );
      }}
      onDiscardEndpoint={() => {
        setEndpoint(undefined);
        setEndpointState({});
      }}
      onDiscardSampling={() => {
        setSampling(undefined);
        setSamplingState({});
      }}
      onReload={reloadAll}
    />
  );
}
