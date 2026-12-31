'use client';

import type { ConsoleSettings, Ledger } from '@cohort-agent/schemas';
import { useCallback, useMemo, useState } from 'react';

import { applySection, readLedger, readSettings, refusalOf, rotateSigningKey } from '@/lib/console-client';
import type { Identity, OrganizationState } from '@/lib/operator';
import { formatMoment } from '@/lib/product/compose';
import { organizationStateOf } from '@/lib/settings-draft';
import { OrganizationPage, type OrganizationStage } from './OrganizationPage';
import type { SectionRefusal, SectionState } from './SettingsControl';
import { useWhoAmI } from './useWhoAmI';

/**
 * The organization screen, on the node (ADR-010 §5.4, §5.5, SUP-1405).
 *
 * `OrganizationPage` is the screen and holds no state; this is the conversation.
 * Two settings sections — the organization itself and the identity provider — plus
 * the key rotation, which is not a section at all: it has its own route, its own
 * officer-and-fresh guard and a generation of its own.
 *
 * ## Two documents, both re-read
 *
 * The settings carry the name, the officers, the export schedule, the provider
 * and the approvals row. The ledger carries the one thing they do not: which key
 * signs now and which ones it succeeded. A rotation moves the second and the
 * generation on the first, so both are re-read after it — a screen that still
 * named the old `kid` would be naming a key that signs nothing (§2.1).
 *
 * ## The provider is the one apply that can lock this organization out
 *
 * Applying an issuer reconfigures the node's token validator: a typo or an
 * unreachable issuer takes the console away from every role, with re-anchoring
 * the pack through a listing redeploy as the only way back (§3.4). The node
 * checks the discovery document and its key set before anything is in force and
 * refuses with 422 `identityProvider.issuer` — so what this screen does is relay
 * that refusal verbatim and keep the draft, which is the one case where a person
 * is about to need the exact sentence the node produced.
 */
export function LiveOrganization({
  identity: initialIdentity,
  initial,
  initialLedger,
  signInHref,
}: {
  identity: Identity;
  initial: ConsoleSettings;
  /** The chain, or `null` where that read did not answer. */
  initialLedger: Ledger | null;
  signInHref: string;
}) {
  const live = useWhoAmI();
  const identity = live !== null && 'identity' in live ? live.identity : initialIdentity;

  const [page, setPage] = useState<ConsoleSettings>(initial);
  const [ledger, setLedger] = useState<Ledger | null>(initialLedger);
  const organization = useMemo(() => dated(organizationStateOf(page, ledger)), [page, ledger]);

  const [name, setName] = useState<string | undefined>(undefined);
  const [schedule, setSchedule] = useState<OrganizationState['export'] | undefined>(undefined);
  const [provider, setProvider] = useState<{ issuer: string; clientId: string; roleClaim: string } | undefined>(
    undefined,
  );
  const [organizationState, setOrganizationState] = useState<SectionState>({});
  const [providerState, setProviderState] = useState<SectionState>({});
  const [stage, setStage] = useState<OrganizationStage>('read');
  const [rotateReason, setRotateReason] = useState('');
  const [rotated, setRotated] = useState<{ kid: string; previousKid: string; generation: number } | undefined>(
    undefined,
  );
  const [rotateRefusal, setRotateRefusal] = useState<SectionRefusal | undefined>(undefined);
  const [rotateBusy, setRotateBusy] = useState(false);

  const reload = useCallback(async (): Promise<void> => {
    const [next, chain] = await Promise.all([readSettings(), readLedger()]);
    if (next !== undefined) {
      setPage((before) => (before.generation === next.generation && before.editable === next.editable ? before : next));
    }
    if (chain !== undefined) setLedger(chain);
  }, []);

  const apply = useCallback(
    async (
      section: 'organization' | 'identity.provider',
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
      // Not on `stale-auth`: the node answered, nothing was applied and nothing
      // could have landed, so there is nothing to read back.
      if (answer.kind === 'stale' || answer.kind === 'unavailable') await reload();
      set({ ...state, stage: 'refused', refusal: refusalOf(answer) });
    },
    [page.generation, reload],
  );

  const rotate = useCallback(async (): Promise<void> => {
    setRotateRefusal(undefined);
    setRotateBusy(true);
    const answer = await rotateSigningKey(rotateReason);
    setRotateBusy(false);
    if (answer.kind === 'ok') {
      const body = answer.body as { kid: string; previousKid: string; generation: number };
      setRotated(body);
      setRotateReason('');
      await reload();
      setStage('rotated');
      return;
    }
    /* Nothing was rotated, or the answer was lost — and for the second the honest
       next step is to read which key is in force: the rotation commits the new
       key only after the record is on the claim, so a published `key.rotated`
       span with no record behind it is a rotation that was attempted and did not
       take (§5.5), and the chain is what says which happened.

       Not for a `stale-auth`, which the node answered: the key did not move, and
       the next step is the officer authenticating again. `POST …/keys/rotate` is
       `@RequiresRole('officer', { fresh: true })`, so this is the refusal an
       officer whose authentication crossed ten minutes mid-confirmation meets. */
    if (answer.kind !== 'stale-auth') await reload();
    setRotateRefusal(refusalOf(answer));
  }, [rotateReason, reload]);

  return (
    <OrganizationPage
      identity={identity}
      organization={organization}
      editableBy={page.editableBy}
      editable={page.editable}
      {...(name === undefined ? {} : { nameDraft: name })}
      {...(schedule === undefined ? {} : { scheduleDraft: schedule })}
      {...(provider === undefined ? {} : { providerDraft: provider })}
      organizationState={organizationState}
      providerState={providerState}
      stage={stage}
      {...(rotated === undefined ? {} : { rotated })}
      rotateReason={rotateReason}
      rotateBusy={rotateBusy}
      {...(rotateRefusal === undefined ? {} : { rotateRefusal })}
      signInHref={signInHref}
      onName={(value) => {
        setOrganizationState((before) => ({ ...before, stage: 'read' }));
        setName(value);
      }}
      onSchedule={(value) => {
        setOrganizationState((before) => ({ ...before, stage: 'read' }));
        setSchedule((before) => ({ ...(before ?? organization.export), schedule: value }));
      }}
      onPrivate={(includePrivate) => {
        setOrganizationState((before) => ({ ...before, stage: 'read' }));
        setSchedule((before) => ({ ...(before ?? organization.export), includePrivate }));
      }}
      onProviderField={(field, value) => {
        setProviderState((before) => ({ ...before, stage: 'read' }));
        setProvider((before) => ({
          ...(before ?? {
            issuer: organization.provider?.issuer ?? '',
            clientId: organization.provider?.clientId ?? '',
            roleClaim: organization.provider?.roleClaim ?? '',
          }),
          [field]: value,
        }));
      }}
      onOrganizationReason={(text) => setOrganizationState((before) => ({ ...before, reason: text }))}
      onProviderReason={(text) => setProviderState((before) => ({ ...before, reason: text }))}
      onApplyOrganization={() => {
        /* The **whole** section, with the officers exactly as the node served
           them: `settings/<g>.json` is whole at every generation and this console
           does not edit that list — authority is the role claim, and a console
           that rewrote the officers would be claiming to decide something it only
           reports (§5.4). */
        void apply(
          'organization',
          {
            displayName: (name ?? organization.displayName).trim(),
            officers: page.settings.organizationSettings.officers,
            export: schedule ?? organization.export,
          },
          organizationState,
          setOrganizationState,
          () => {
            setName(undefined);
            setSchedule(undefined);
          },
        );
      }}
      onApplyProvider={() => {
        if (page.settings.identityProvider === undefined) return;
        void apply(
          'identity.provider',
          {
            ...page.settings.identityProvider,
            issuer: (provider?.issuer ?? '').trim(),
            clientId: (provider?.clientId ?? '').trim(),
            roleClaim: (provider?.roleClaim ?? '').trim(),
          },
          providerState,
          setProviderState,
          () => setProvider(undefined),
        );
      }}
      onDiscardOrganization={() => {
        setName(undefined);
        setSchedule(undefined);
        setOrganizationState({});
      }}
      onDiscardProvider={() => {
        setProvider(undefined);
        setProviderState({});
      }}
      onRotate={() => {
        setRotated(undefined);
        setRotateRefusal(undefined);
        setStage('rotating');
      }}
      onRotateReason={setRotateReason}
      onConfirmRotate={() => void rotate()}
      onCancelRotate={() => {
        setStage('read');
        setRotateReason('');
        setRotateRefusal(undefined);
        setRotateBusy(false);
      }}
      onReload={() => {
        void (async () => {
          await reload();
          setName(undefined);
          setSchedule(undefined);
          setProvider(undefined);
          setOrganizationState({});
          setProviderState({});
        })();
      }}
    />
  );
}

/**
 * The key dates as a reader reads them.
 *
 * The chain carries ISO moments and `formatMoment` is the one place this product
 * turns one into a sentence, so it happens here rather than inside the component:
 * the component is mounted in stories with a date already in it, and a story that
 * had to carry an ISO string would be a story about the formatter.
 */
function dated(state: OrganizationState): OrganizationState {
  return {
    ...state,
    ...(state.key === undefined
      ? {}
      : {
          key: {
            kid: state.key.kid,
            ...(state.key.since === undefined ? {} : { since: formatMoment(state.key.since) }),
          },
        }),
    retiredKeys: state.retiredKeys.map((key) => ({
      kid: key.kid,
      ...(key.retired === undefined ? {} : { retired: formatMoment(key.retired) }),
    })),
  };
}
