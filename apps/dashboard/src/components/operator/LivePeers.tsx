'use client';

import type { ConsolePeers, PeerInspection, PinnedRootDocument, TrustChange } from '@cohort-agent/schemas';
import { useCallback, useMemo, useState } from 'react';

import { operator } from '@/copy/operator';
import {
  applyPeers as applyPeersWrite,
  importRoot as importRootWrite,
  inspectPeer as inspectPeerWrite,
  readPeers,
  refusalOf,
} from '@/lib/console-client';
import type { ApprovedPeer, Identity, PeerEvidence } from '@/lib/operator';
import {
  addAndApprove,
  approvedPeersOf,
  approveVersion,
  evidenceOf,
  revokeVersion,
  trustGenerationsOf,
} from '@/lib/peers-draft';
import { fill, formatMoment } from '@/lib/product/compose';
import { type PeersFlow, PeersPage } from './PeersPage';
import type { SectionRefusal } from './SettingsControl';
import { useWhoAmI } from './useWhoAmI';

/**
 * The peers screen, on the node (ADR-010 §4.4, SUP-1419).
 *
 * `PeersPage` is the screen and holds no state; this is the conversation behind
 * it. One read, three writes, and the rule SUP-1405 fixed for all of them: every
 * control is drawn from `whoami` and the served document, never from a table in
 * the browser, and every refusal is the state the node put it in rather than an
 * error.
 *
 * ## Re-read after anything that moved the generation
 *
 * The served document carries four things that move together — the trust in
 * force, `generation`, `open` per peer and the chain's history — so one re-read
 * answers an apply, a 409 and a lost answer alike. `open` is the reason it cannot
 * be skipped after a revoke: it is counted by the very store the revoke empties,
 * and a confirmation drawn from a stale read would promise a number the next
 * apply disagrees with.
 *
 * It is **not** re-read after a `stale-auth`: the node answered, nothing was
 * applied and nothing could have landed, so the next step is the officer
 * authenticating again and never a re-read (the rule `console-client.ts` keeps).
 *
 * ## Adding and approving are one request
 *
 * A host the trust in force does not name needs an `add`, and an `add` with no
 * `approve` beside it leaves a peer whose first handshake is
 * `pack.no-approved-digests` — an ERROR about a misconfigured deployment rather
 * than a decision about the peer. `addAndApprove` is the pairing and this
 * component never sends half of it (ADR-010 §4a item 4).
 *
 * ## The pinned-root document is read here and sent unread
 *
 * The file is parsed in the browser far enough to say which root and which cloud
 * it claims to be — so an officer can see what they chose before they sign for it
 * — and then posted verbatim. Every decision about whether it may be pinned is the
 * node's: the shape, the fingerprint against the certificate in it, and the
 * pin-time verdict. A browser-side opinion in front of that would be a second
 * answer to the one question this enclave is the only one that may answer.
 */
export function LivePeers({
  identity: initialIdentity,
  initial,
  signInHref,
}: {
  identity: Identity;
  /** The peers this node is running, read on the server with the same token. */
  initial: ConsolePeers;
  signInHref: string;
}) {
  const live = useWhoAmI();
  const identity = live !== null && 'identity' in live ? live.identity : initialIdentity;

  const [page, setPage] = useState<ConsolePeers>(initial);

  const [hostname, setHostname] = useState('');
  const [cloud, setCloud] = useState('');
  const [build, setBuild] = useState('');
  const [inspecting, setInspecting] = useState(false);
  const [inspection, setInspection] = useState<PeerInspection | undefined>(undefined);
  const [inspectRefusal, setInspectRefusal] = useState<SectionRefusal | undefined>(undefined);

  const [listingVersion, setListingVersion] = useState('');
  const [organization, setOrganization] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [apply, setApply] = useState<PeersFlow>({});

  const [revoking, setRevoking] = useState<{ peer: ApprovedPeer; digest: string } | undefined>(undefined);
  const [revoke, setRevoke] = useState<PeersFlow>({});

  const [importOpen, setImportOpen] = useState(false);
  const [file, setFile] = useState<{ name: string; size: string } | undefined>(undefined);
  const [rootDocument, setRootDocument] = useState<PinnedRootDocument | undefined>(undefined);
  const [importing, setImporting] = useState(false);
  const [importState, setImportState] = useState<PeersFlow & { cloud?: string }>({});

  const approved = useMemo(() => approvedPeersOf(page, formatMoment), [page]);
  const history = useMemo(
    () => trustGenerationsOf(page.history ?? [], page.generation, { moved: movedLine, moment: formatMoment }),
    [page],
  );
  const evidence: PeerEvidence | undefined = useMemo(
    () => (inspection === undefined ? undefined : evidenceOf(inspection)),
    [inspection],
  );

  const reload = useCallback(async (): Promise<void> => {
    const next = await readPeers();
    // A document that did not come back leaves the one on screen alone: it is the
    // same document it was, and emptying it would be this screen reporting that
    // this organization approves nobody on the strength of one failed read.
    if (next !== undefined) setPage(next);
  }, []);

  const inspect = useCallback(async (): Promise<void> => {
    const host = hostname.trim();
    if (host === '') return;
    setInspecting(true);
    setInspectRefusal(undefined);
    setInspection(undefined);
    setApply({});
    const answer = await inspectPeerWrite({
      hostname: host,
      ...(cloud.trim() === '' ? {} : { cloud: cloud.trim() }),
      ...(build.trim() === '' ? {} : { cloudBuild: build.trim() }),
    });
    setInspecting(false);
    if (answer.kind === 'ok') {
      const reported = answer.body as PeerInspection;
      setInspection(reported);
      /* The version to approve it as, pre-filled from what this organization
         already approved this very digest as, and empty where it has approved
         nothing — a console that invented a listing version would be recording a
         claim about somebody else's release into a signed generation. */
      setListingVersion(reported.listingVersion ?? '');
      return;
    }
    setInspectRefusal(refusalOf(answer));
  }, [hostname, cloud, build]);

  /** One apply, with the node's answer kept as the state it is. */
  const write = useCallback(
    async (
      body: Parameters<typeof applyPeersWrite>[0],
      set: (next: PeersFlow | ((before: PeersFlow) => PeersFlow)) => void,
      done: () => void,
    ): Promise<void> => {
      set((before) => ({ ...before, stage: 'signing' }));
      const answer = await applyPeersWrite(body);
      if (answer.kind === 'ok') {
        const applied = answer.body as { generation: number; receiptSpanId: string };
        await reload();
        done();
        set({ stage: 'signed', generation: applied.generation, receiptSpanId: applied.receiptSpanId });
        return;
      }
      if (answer.kind === 'role') {
        done();
        set({ stage: 'refused', refusal: refusalOf(answer) });
        return;
      }
      // Not on `stale-auth`: the node answered, nothing was applied and nothing
      // could have landed, so there is nothing to read back.
      if (answer.kind === 'stale' || answer.kind === 'unavailable') await reload();
      set((before) => ({ ...before, stage: 'refused', refusal: refusalOf(answer) }));
    },
    [reload],
  );

  const approve = useCallback(async (): Promise<void> => {
    if (inspection?.observedDigest === undefined) return;
    const cloudBuild = inspection.cloudBuild ?? build.trim();
    const base = {
      hostname: inspection.hostname,
      cloudBuild,
      listingVersion: listingVersion.trim(),
      digest: inspection.observedDigest,
      baseGeneration: page.generation,
      reason: apply.reason ?? '',
    };
    const body = inspection.approved
      ? approveVersion(base)
      : addAndApprove({
          ...base,
          organization: organization.trim(),
          displayName: displayName.trim(),
          cloud: inspection.cloud ?? cloud.trim(),
        });
    await write(body, setApply, () => {
      /* The card goes once the version on it is applied: what it said is now a
         row of the table below, and leaving it up would offer an `Approve` for a
         version this organization has already approved. */
      setInspection(undefined);
      setOrganization('');
      setDisplayName('');
    });
  }, [inspection, build, cloud, listingVersion, organization, displayName, page.generation, apply.reason, write]);

  const confirmRevoke = useCallback(async (): Promise<void> => {
    if (revoking === undefined) return;
    await write(
      revokeVersion({
        hostname: revoking.peer.hostname,
        digest: revoking.digest,
        baseGeneration: page.generation,
        reason: revoke.reason ?? '',
      }),
      setRevoke,
      () => setRevoking(undefined),
    );
  }, [revoking, page.generation, revoke.reason, write]);

  const chooseFile = useCallback(async (chosen: File): Promise<void> => {
    setFile({ name: chosen.name, size: `${Math.max(1, Math.round(chosen.size / 1024))} kB` });
    /* The stage and the refusal are about the last import and this is a new one;
       the reason is the officer's own words about the change they are making, and
       choosing a second file does not unmake them. */
    setImportState((before) => ({ ...(before.reason === undefined ? {} : { reason: before.reason }) }));
    try {
      const parsed = JSON.parse(await chosen.text()) as PinnedRootDocument;
      /* Only the four fields the summary names are read, and only so the officer
         can see what they chose before they sign for it. Everything that decides
         whether it may be pinned is the node's. */
      if (
        typeof parsed?.cloud === 'string' &&
        typeof parsed?.name === 'string' &&
        typeof parsed?.pinnedBy === 'string' &&
        typeof parsed?.pinnedAt === 'string'
      ) {
        setRootDocument(parsed);
        return;
      }
      setRootDocument(undefined);
    } catch {
      setRootDocument(undefined);
    }
  }, []);

  const importRoot = useCallback(async (): Promise<void> => {
    if (rootDocument === undefined) return;
    setImporting(true);
    const answer = await importRootWrite({
      root: rootDocument,
      baseGeneration: page.generation,
      reason: importState.reason ?? '',
    });
    setImporting(false);
    if (answer.kind === 'ok') {
      const done = answer.body as { generation: number; receiptSpanId: string; cloud: string };
      await reload();
      setFile(undefined);
      setRootDocument(undefined);
      setImportOpen(false);
      setImportState({
        stage: 'signed',
        generation: done.generation,
        receiptSpanId: done.receiptSpanId,
        cloud: done.cloud,
      });
      return;
    }
    if (answer.kind === 'stale' || answer.kind === 'unavailable') await reload();
    setImportState((before) => ({ ...before, stage: 'refused', refusal: refusalOf(answer) }));
  }, [rootDocument, page.generation, importState.reason, reload]);

  return (
    <PeersPage
      identity={identity}
      approved={approved}
      generation={page.generation}
      editable={page.editable}
      history={history}
      hostname={hostname}
      inspectCloud={cloud}
      inspectBuild={build}
      inspecting={inspecting}
      {...(evidence === undefined ? {} : { evidence })}
      {...(inspectRefusal === undefined ? {} : { inspectRefusal })}
      listingVersion={listingVersion}
      organization={organization}
      displayName={displayName}
      apply={apply}
      {...(revoking === undefined ? {} : { revoking })}
      revoke={revoke}
      importOpen={importOpen}
      {...(file === undefined ? {} : { importFile: file })}
      {...(rootDocument === undefined
        ? {}
        : {
            importRoot: {
              name: rootDocument.name,
              cloud: rootDocument.cloud,
              pinnedBy: rootDocument.pinnedBy,
              pinnedAt: formatMoment(rootDocument.pinnedAt),
            },
          })}
      importing={importing}
      importState={importState}
      signInHref={signInHref}
      onHostname={(value) => {
        setHostname(value);
        /* A new hostname drops the card: the evidence on screen is about the host
           that was asked, and leaving it up beside a different hostname would
           offer an approval for the wrong one. */
        setInspection(undefined);
        setInspectRefusal(undefined);
        setApply({});
      }}
      onInspectCloud={setCloud}
      onInspectBuild={setBuild}
      onInspect={() => void inspect()}
      onListingVersion={(value) => {
        setApply((before) => ({ ...before, stage: 'read' }));
        setListingVersion(value);
      }}
      onOrganization={setOrganization}
      onDisplayName={setDisplayName}
      onApplyReason={(text) => setApply((before) => ({ ...before, reason: text }))}
      onApprove={() => void approve()}
      onRevoke={(peer, digest) => {
        setRevoke({});
        setRevoking({ peer, digest });
        /* One flow at a time. The evidence card carries a reason field and an
           apply of its own, and a screen with two of each on it asks an officer
           to notice which one they are filling in — on the surface where the
           cost of filling in the wrong one is a signed generation. */
        setInspection(undefined);
        setApply({});
      }}
      onRevokeReason={(text) => setRevoke((before) => ({ ...before, reason: text }))}
      onConfirmRevoke={() => void confirmRevoke()}
      onCancelRevoke={() => {
        setRevoking(undefined);
        setRevoke({});
      }}
      onOpenImport={() => {
        setImportOpen(true);
        setImportState({});
      }}
      onChooseFile={(chosen) => void chooseFile(chosen)}
      onImportReason={(text) => setImportState((before) => ({ ...before, reason: text }))}
      onImport={() => void importRoot()}
      onReload={() => {
        void (async () => {
          await reload();
          setApply({});
          setRevoke({});
          setRevoking(undefined);
          setInspectRefusal(undefined);
          setImportState({});
        })();
      }}
    />
  );
}

/**
 * What one generation changed, in the screen's own words.
 *
 * Four kinds of generation and a fifth that is none of them: the anchor the
 * officer signed in the pack, an `add`, an `approve`, a `revoke` — of one version
 * or of the peer as a whole — and a root somebody pinned. A generation the
 * records describe as none of these is a generation this version of the console
 * has no word for, and it says so rather than drawing an empty cell (§3.4's
 * re-anchor and §3.7's import are the two that reach it today).
 */
function movedLine(entry: TrustChange): string {
  const copy = operator.peers;
  if (entry.generation === 0) return copy.movedAnchor;
  const lines: string[] = [];
  if (entry.added !== undefined) lines.push(fill(copy.movedAdded, { name: entry.added.displayName }));
  if (entry.approved !== undefined) {
    lines.push(fill(copy.movedApproved, { digest: entry.approved.digest.slice(0, 12), name: entry.approved.hostname }));
  }
  if (entry.revoked !== undefined) {
    lines.push(
      entry.revoked.digest === undefined
        ? fill(copy.movedRevokedAll, { name: entry.revoked.hostname })
        : fill(copy.movedRevoked, { digest: entry.revoked.digest.slice(0, 12), name: entry.revoked.hostname }),
    );
  }
  if (entry.pinnedRoot !== undefined) lines.push(fill(copy.movedRoot, { cloud: entry.pinnedRoot.cloud }));
  if (lines.length === 0) return copy.movedNothing;
  return lines.join(' · ');
}
