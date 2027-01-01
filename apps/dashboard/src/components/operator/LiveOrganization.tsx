'use client';

import type { ConsoleSettings, Ledger } from '@cohort-agent/schemas';
import { useCallback, useMemo, useState } from 'react';

import {
  applySection,
  downloadRefusalOf,
  exportArchive,
  exportHref,
  importArchive,
  readLedger,
  readSettings,
  refusalOf,
  rotateSigningKey,
} from '@/lib/console-client';
import type { Identity, OrganizationState } from '@/lib/operator';
import { formatMoment } from '@/lib/product/compose';
import { organizationStateOf } from '@/lib/settings-draft';
import {
  type DownloadName,
  type ExportState,
  type ImportState,
  OrganizationPage,
  type OrganizationStage,
} from './OrganizationPage';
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
 *
 * ## The downloads are fetched, so that a refused one has somewhere to go
 *
 * Both were an `<a href download>` and nothing else until SUP-1447, and an answer
 * that was not 200 left the officer on `/console/settings` with no file and no
 * message — QA measured exactly that against SUP-1445's 500. The relay had the
 * node's refusal all along; nothing in a `download` navigation comes back here to
 * read it. So the click is taken over, the bytes are fetched and put on the disk
 * from a blob, and the refusal is drawn under the download it belongs to. The
 * anchor stays an anchor, so a page whose script never ran is the download it
 * always was.
 *
 * It costs holding one archive in memory. The import on the other half of this
 * card already holds a bigger one — `JSON.parse(await archive.text())` is a
 * UTF-16 string plus the whole object graph — so this is not a new class of cost,
 * and a download nobody can see fail is.
 *
 * ## The import reads the file here and parses it here, and nowhere else
 *
 * A file control hands this component a `File`; the node takes a JSON document.
 * So the text is read in the browser and parsed once, and a file that is not JSON
 * at all is refused **by this screen**, in its own words — the node was never
 * asked, and the uncheckable panel's sentence about *the node's own answer* would
 * be attributing one to it. Everything the node does refuse — the 422
 * `field: officer` above all — travels back whole.
 *
 * Both documents are re-read after an import, for the reason they are re-read
 * after a rotation and one more: the import adopts the archive's signing keys as
 * **retired** keys of this node and republishes `identity.json`, so the keys the
 * screen lists under the signing key are wrong until the chain is read again
 * (§3.7).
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
  /**
   * Who is signed in, re-read every thirty seconds and once more the moment the
   * node says the authentication is stale.
   *
   * The step-up gate in front of the private download is drawn from
   * `authenticatedMinutesAgo`, and React does not re-render on a clock tick: an
   * officer whose ten minutes run out between the screen being drawn and the
   * button being pressed meets the refusal with the gate still down. Asking
   * `whoami` again on that refusal flips the card into the state it would have
   * been in had it known, now rather than at the next poll (CTO decision on
   * SUP-1447, constraint 2).
   */
  const [authRead, setAuthRead] = useState(0);
  const live = useWhoAmI('/api/whoami', authRead);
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
  const [archive, setArchive] = useState<File | null>(null);
  const [importState, setImportState] = useState<ImportState>({});
  const [exportState, setExportState] = useState<ExportState>({});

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

  /**
   * One of the two downloads, pressed.
   *
   * Three outcomes and each is a state of that one control: the node is producing
   * the file, the file is on the disk and the screen is where it was, or no file
   * came back and the reason is under the button. Nothing is re-read on any of
   * them — an export writes nothing, so there is no generation to catch up with
   * and a `stale-auth` here is the node saying so rather than something that may
   * have landed.
   *
   * Keyed by which download it was, because an officer may be waiting for both
   * and the two are refused for different reasons: only the private store is
   * behind the ten minutes.
   */
  const runDownload = useCallback(async (which: DownloadName): Promise<void> => {
    setExportState((before) => ({ ...before, [which]: { stage: 'preparing' } }));
    const answer = await exportArchive(which === 'withPrivateStore');
    if (answer.kind === 'ok') {
      setExportState((before) => ({ ...before, [which]: {} }));
      save(answer.blob, answer.filename);
      return;
    }
    /* Nothing is re-read: an export writes nothing, so there is no generation to
       catch up with. `whoami` is, and only on `stale-auth` — the node has just
       said the ten minutes are up, and the gate in front of this control is drawn
       from an `auth_time` this screen last read up to thirty seconds ago. */
    if (answer.kind === 'stale-auth') setAuthRead((before) => before + 1);
    setExportState((before) => ({ ...before, [which]: { stage: 'refused', refusal: downloadRefusalOf(answer) } }));
  }, []);

  /**
   * The archive an officer chose, read, parsed and sent.
   *
   * Two kinds of failure and two different panels, and which is which is the
   * point: a file this console could not read or could not parse is **its own**
   * answer, because nothing left the container, and everything else is whatever
   * the node says about an archive it did read, relayed verbatim.
   */
  const runImport = useCallback(async (): Promise<void> => {
    if (archive === null) return;
    setImportState({ stage: 'sending' });

    let document: unknown;
    try {
      document = JSON.parse(await archive.text());
    } catch (cause) {
      setImportState({ stage: 'unreadable', unreadable: cause instanceof Error ? cause.message : String(cause) });
      return;
    }

    const answer = await importArchive(document);
    if (answer.kind === 'ok') {
      const body = answer.body as {
        generation: number;
        source: { organization: string; generation: number; hostname?: string };
        receiptSpanId: string;
      };
      /* Both documents, and the ledger for a reason of its own: the import adopts
         the archive's signing keys as retired ones of this node, so the list
         under the signing key is a generation behind until the chain is read
         again. */
      await reload();
      setImportState({
        stage: 'imported',
        imported: {
          generation: body.generation,
          source: body.source.hostname ?? body.source.organization,
          sourceGeneration: body.source.generation,
          receiptSpanId: body.receiptSpanId,
        },
      });
      return;
    }
    /* Not on `stale-auth`, which the node answered with nothing applied; on
       everything else the archive may have landed, and the honest next step is to
       read which generation is in force. */
    if (answer.kind !== 'stale-auth') await reload();
    setImportState({ stage: 'refused', refusal: refusalOf(answer) });
  }, [archive, reload]);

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
      exportHrefs={{ archive: exportHref(false), withPrivateStore: exportHref(true) }}
      exportState={exportState}
      importState={importState}
      {...(archive === null ? {} : { importFile: archive.name })}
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
      onDownload={(which) => void runDownload(which)}
      onChooseArchive={(file) => {
        setArchive(file);
        setImportState({});
      }}
      onImport={() => void runImport()}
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
 * The bytes, on the officer's disk.
 *
 * An object URL and a synthetic anchor click, which is how a file that was
 * `fetch`ed rather than navigated to reaches a Downloads folder. It is here and
 * not in `console-client.ts` for two reasons: that module is this browser's half
 * of the conversation with the relay and this is the DOM, and a `console-client`
 * with no DOM in it is one the `unit` project can read in plain Node.
 */
function save(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = 'noopener';
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  /* Not on this tick: the download is queued off the click, and a URL revoked
     synchronously after it is a file some browsers queue against nothing. */
  setTimeout(() => URL.revokeObjectURL(url), 0);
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
