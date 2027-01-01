import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { type BundleManifest, MANIFEST_FILE, payloadsFromSpansFile, SPAN, spanIdOf } from '@cohort-agent/receipts';
import type { HandshakeDecision, PublicNodeStatus, SessionList } from '@cohort-agent/schemas';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { NodeIdentityService } from '../identity/node-identity.service.js';
import { SessionRecorders } from '../receipts/session-recorders.service.js';
import {
  CLINIC_PROPOSAL,
  Cohort,
  type FakeIdentityProvider,
  type Peer,
  startIdentityProvider,
} from '../testing/index.js';

/**
 * What a start makes of the session stores it finds on the claim (SUP-1438).
 *
 * `COHORT_RECEIPTS_DIR` is a directory on the claim, so a session's store outlives
 * the process that opened it — but only `COHORT_SESSION_ID` is re-opened from
 * configuration, and through `0.2.2` every other session's receipts were on the
 * volume and published nowhere. The cost was the one that matters for a recording:
 * `verify --from` over five hosts assembled a console-started session out of the
 * hosts that had not restarted, with the restarted host's handshake documents and
 * archived evidence missing, and reported NOT VERIFIED.
 *
 * So the suite is two lifetimes over one set of receipt directories. Lab A ends
 * the first with four stores — its bootstrap one, a session a requester minted and
 * it agreed to, one a caller opened and it declined, and one whose answer the
 * gateway suppressed — and what the second start makes of them is the whole of the
 * fix: every store is re-opened and served, each one is published on the terms it
 * earned in the lifetime that wrote it, and the rows say what the spans on the
 * volume say rather than what this process has seen.
 *
 * The last of those is where SUP-1451 was found: a row's answer was read out of the
 * process's own results and not out of its receipts, so a session that had produced
 * a range reported `No answer` after the restart while the duration beside it, read
 * off the very receipt the answer should have come from, stayed right.
 */
describe('the session stores a start finds on the claim', () => {
  let cohort: Cohort | undefined;
  let idp: FakeIdentityProvider;
  let clinic: Peer;
  let lab: Peer;
  let receiptsDirectories: Record<string, string>;
  let stateDirectories: Record<string, string>;
  let stateKeys: Record<string, string>;

  /** The session the Clinic minted and asked Lab A under, agreed by both. */
  const agreed = mint('01JQ4Z8KPV');
  /** A store a caller opened on Lab A and never agreed anything on. */
  const declined = mint('01JQ4Z8KPW');
  /** A store whose result the gateway suppressed below `k` before it left. */
  const suppressed = mint('01JQ4Z8KPX');

  /** The kid every span of Lab A's half of the agreed session was signed under. */
  let firstLifetimeKids: string[];
  /** The span ids the first lifetime filed under the agreed session, on Lab A. */
  let firstLifetimeSpans: string[];
  /** When the second lifetime began, so a row's window can be held to the first. */
  let restartedAt: number;

  beforeAll(async () => {
    /* Lab A as the deployment the defect was found on: an identity provider, and
       therefore a claim — `COHORT_RECEIPTS_DIR` is `<state.mountPath>/receipts` in
       the chart, so the receipt stores and the sealed state are on the one volume.
       The Clinic keeps no claim, which is the other half of the recording stand and
       has to go on behaving as it did. */
    idp = await startIdentityProvider({ displayName: 'Lab A identity' });
    receiptsDirectories = {
      clinic: await mkdtemp(join(tmpdir(), 'cohort-receipts-clinic-')),
      'lab-a': await mkdtemp(join(tmpdir(), 'cohort-receipts-lab-a-')),
    };
    stateDirectories = { 'lab-a': await mkdtemp(join(tmpdir(), 'cohort-state-lab-a-')) };
    stateKeys = { 'lab-a': randomBytes(32).toString('base64') };

    const first = await start();
    const decision = await initiate(first, agreed);
    expect(decision.outcome).toBe('ADMITTED');

    /* A second store, opened the way a caller's prove opens one and refused. It is
       driven through the registry because what it takes on the wire is a
       well-formed prove per id, which `session-receipts.e2e` already holds the gate
       to; what this suite is about is what becomes of the store afterwards. */
    const opened = await first.peer('lab-a').node.get(SessionRecorders).open(declined);
    opened.receipts.emit({
      name: SPAN.handshakeOutcome,
      attributes: {
        outcome: 'DECLINED',
        stage: 'boundary.responder',
        'peer.hostname': first.peer('clinic').hostname,
        'exchange.hash': 'a'.repeat(64),
      },
    });

    /* The answer the agreed session produced, as the egress gateway framed it: the
       one record of what a session ended with that outlives the process which ran
       it. Emitted through the real store, because what is under test is the read
       after the restart and not the arc that produces a result — `cohort-psi.e2e`
       drives that over five nodes. A second store carries the other framing, a
       count the gateway suppressed below `k`. */
    for (const [sessionId, wasSuppressed] of [
      [agreed, false],
      [suppressed, true],
    ] as const) {
      // `open` answers the store already open for a session, so the agreed one is
      // the very store Lab A's handshake filed under.
      const session = await first.peer('lab-a').node.get(SessionRecorders).open(sessionId);
      session.receipts.emit({
        name: SPAN.egressMessage,
        attributes: {
          'egress.decision': 'allow',
          'message.schema': 'CohortResult',
          'message.hash': (wasSuppressed ? 'c' : 'b').repeat(64),
          'egress.k': 10,
          'egress.width': 20,
          'egress.suppressed': wasSuppressed,
        },
      });
    }

    /* An operator ending the refused session, so the restart has a stop to find:
       after `session.stopped` nothing new is admitted or sent under that id
       (ADR-010 §5.1), and a start that forgot it would re-open a session its
       operator had ended. */
    const ended = await fetch(`${first.peer('lab-a').nodeOrigin}/internal/console/sessions/${declined}/stop`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${await operator()}` },
      body: '{}',
    });
    expect(ended.status).toBe(200);

    firstLifetimeKids = await journalKids(first.peer('lab-a'), agreed);
    firstLifetimeSpans = (await publishedSpans(first.peer('lab-a'), agreed)).map((span) => span.spanId);
    expect(firstLifetimeSpans.length).toBeGreaterThan(0);

    // The restart: the same receipt directories, a new process, and therefore a new
    // receipt key — the one every span above was signed under is retired into the
    // key history the claim carries (SUP-1430).
    await first.peer('lab-a').node.get(SessionRecorders).flush();
    await first.stop();
    restartedAt = Date.now();
    cohort = await start();
  }, 240_000);

  afterAll(async () => {
    await cohort?.stop();
    await idp?.close();
  });

  const start = async (): Promise<Cohort> => {
    const run = await Cohort.start(['clinic', 'lab-a'], {
      signedReceipts: true,
      receiptsDirectories,
      identityProviders: { 'lab-a': idp.pack },
      oidcClientSecrets: { 'lab-a': 'the-dashboards-secret' },
      stateDirectories,
      stateKeys,
    });
    clinic = run.peer('clinic');
    lab = run.peer('lab-a');
    return run;
  };

  const operator = async (): Promise<string> =>
    await idp.token({ roles: ['operator'], preferredUsername: 'l.operator' });

  const viewer = async (): Promise<string> => await idp.token({ roles: ['viewer'] });

  /** An id of the shape a node mints: `s-` and a ULID in Crockford base32. */
  function mint(suffix: string): string {
    return `s-${suffix.toUpperCase().padEnd(26, 'Z').slice(0, 26)}`;
  }

  const initiate = async (run: Cohort, requesterSessionId: string): Promise<HandshakeDecision> => {
    const response = await fetch(`${run.peer('clinic').nodeOrigin}/internal/handshake/initiate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        peerOrganization: 'lab-a',
        datasetId: 'clinic-records',
        proposal: CLINIC_PROPOSAL,
        requesterSessionId,
      }),
    });
    return (await response.json()) as HandshakeDecision;
  };

  /** What an unauthenticated reader on a peer's gate is served. */
  const published = async (peer: Peer, path: string): Promise<Response> =>
    await fetch(`${peer.gateOrigin}/.well-known/cohort-agent/receipts/${path}`);

  const manifestOf = async (peer: Peer, sessionId: string): Promise<BundleManifest> => {
    const response = await published(peer, `${sessionId}/${MANIFEST_FILE}`);
    expect(response.status, `${peer.organization} ${sessionId} manifest`).toBe(200);
    return (await response.json()) as BundleManifest;
  };

  /** The spans one session's published bundle carries on one node. */
  const publishedSpans = async (peer: Peer, sessionId: string): Promise<{ spanId: string; name: string }[]> => {
    const response = await published(peer, `${sessionId}/spans/${peer.organization}.otlp.json`);
    expect(response.status, `${peer.organization} ${sessionId} spans`).toBe(200);
    return payloadsFromSpansFile(await response.text()).map((payload) => ({
      spanId: spanIdOf(payload),
      name: (payload.span as { name: string }).name,
    }));
  };

  /**
   * The key ids one store's signatures were made with, read off the journal the
   * bundle's spans file is derived from — the same read `verify` does.
   */
  const journalKids = async (peer: Peer, sessionId: string): Promise<string[]> => {
    const path = join(peer.receiptsDirectory, sessionId, 'journal', 'receipts.jsonl');
    const text = await readFile(path, 'utf8').catch(() => '');
    return text
      .split('\n')
      .filter((line) => line.trim() !== '')
      .map((line) => {
        const { jws } = JSON.parse(line) as { jws: string };
        const header = JSON.parse(Buffer.from(jws.split('.')[0] ?? '', 'base64url').toString('utf8')) as {
          kid?: string;
        };
        return header.kid ?? '';
      });
  };

  const sessionList = async (peer: Peer): Promise<SessionList> => {
    const response = await fetch(`${peer.nodeOrigin}/internal/console/sessions`, {
      headers: { accept: 'application/json', authorization: `Bearer ${await viewer()}` },
    });
    expect(response.status).toBe(200);
    return (await response.json()) as SessionList;
  };

  describe('every store on the claim', () => {
    /**
     * The defect itself: after the restart the rendered session answered 200 and
     * the session the node had minted answered 404, although its receipts were on
     * the volume all along.
     */
    it('is re-opened, and its manifest is served on both nodes', async () => {
      for (const peer of [clinic, lab]) {
        expect((await manifestOf(peer, agreed)).sessionId).toBe(agreed);
        expect((await manifestOf(peer, peer.sessionId)).sessionId).toBe(peer.sessionId);
      }
      // Including the one nothing was agreed on: a refusal is a receipt like any
      // other, and a reader handed the id may fetch it by name.
      expect((await manifestOf(lab, declined)).sessionId).toBe(declined);
    });

    it('carries the spans of the lifetime that wrote them, signed by the key of that process', async () => {
      const spans = await publishedSpans(lab, agreed);

      // Every span the first lifetime filed is in the bundle the second publishes:
      // the journal is append-only and the spans file is derived from the whole of
      // it, which is what makes a store worth re-opening at all.
      expect(spans.map((span) => span.spanId)).toEqual(expect.arrayContaining(firstLifetimeSpans));
      expect(spans.map((span) => span.name)).toContain(SPAN.handshakeOutcome);

      // And the key each was signed under is one this deployment still publishes:
      // retired, because the process that held it ended with the first lifetime
      // (SUP-1430). Without that half the bundle would be served and unverifiable.
      const document = lab.node.get(NodeIdentityService).document;
      const retired = (document.keys.retiredReceipt ?? []).map((key) => key.kid);
      expect(firstLifetimeKids.length).toBeGreaterThan(0);
      expect(new Set(firstLifetimeKids).size).toBe(1);
      expect(retired).toContain(firstLifetimeKids[0]);
      expect(document.keys.receipt.kid).not.toBe(firstLifetimeKids[0]);
    });
  });

  describe('what the re-opened sessions publish', () => {
    it('is the index a reader with a hostname resolves, newest session first', async () => {
      const index = (await (await published(lab, '')).json()) as { sessions: string[] };

      // The agreed session is published because it was agreed, which is read off
      // the outcome spans on the volume and not off a flag this start invented.
      expect(index.sessions).toContain(agreed);
      expect(index.sessions).toContain(lab.sessionId);
      // And it is first, because `verify --from` with no `--session` takes the
      // first entry: a restart must not move the no-argument form onto the
      // bootstrap store, whose own receipts are older than this session's.
      expect(index.sessions.at(0)).toBe(agreed);
      // The store nothing was agreed on stays off the index across a restart
      // exactly as it does within one lifetime, so a peer cannot fill a restarted
      // node's published index with sessions nobody agreed to.
      expect(index.sessions).not.toContain(declined);
    });

    it('is the session in force on the board, and not the deployment’s own store', async () => {
      const response = await fetch(`${lab.gateOrigin}/public/status`);
      expect(response.status).toBe(200);
      const status = (await response.json()) as PublicNodeStatus;

      expect(status.sessionId).toBe(agreed);
      expect(status.sessions?.map((session) => session.id)).toContain(agreed);
      expect(status.sessions?.map((session) => session.id)).not.toContain(declined);
    });
  });

  describe('the operator’s own list', () => {
    it('has a row per store, with what the spans on the claim say about it', async () => {
      const list = await sessionList(lab);
      const row = list.sessions.find((session) => session.id === agreed);

      // The projection these counts come from is rebuilt from the journal: a row
      // of zeroes beside a bundle full of receipts would be a different claim
      // from the one the evidence makes.
      expect(row).toBeDefined();
      expect(row?.outcomes.admitted).toBeGreaterThanOrEqual(1);
      expect(row?.participants).toContain('Clinic');
      // Started when the first receipt was filed under it, in the lifetime that
      // ran it, and not when this process re-opened its directory — which is also
      // what orders the published index across a restart.
      expect(new Date(row?.startedAt ?? 0).getTime()).toBeLessThan(restartedAt);
      // The refused store is on the operator's list, where it belongs: whoever
      // runs this node should see a peer opening sessions on it.
      expect(list.sessions.map((session) => session.id)).toContain(declined);
      expect(list.sessions.find((session) => session.id === declined)?.outcomes.declined).toBe(1);
    });

    /**
     * The defect SUP-1451 filed: `end` came out of `SessionStateService`, which is
     * this process's own list of results, so every session an earlier lifetime ran
     * reported `No answer` — beside a duration read off the receipts that was
     * right, which is what gave it away. Both facts come off the same receipt now.
     */
    it('reports what a session produced in the lifetime before, not “no answer”', async () => {
      const list = await sessionList(lab);

      expect(list.sessions.find((session) => session.id === agreed)?.end).toBe('range');
      // And in the framing the gateway released it in: a count it suppressed below
      // `k` is not a band, and the receipt is what says which it was.
      expect(list.sessions.find((session) => session.id === suppressed)?.end).toBe('suppressed');

      // A session that produced nothing still reports `none`, which is a state and
      // not an error: the refused store never had a result to lose.
      expect(list.sessions.find((session) => session.id === declined)?.end).toBe('none');
    });

    it('ends the window on the same receipt it reads the answer off', async () => {
      const row = (await sessionList(lab)).sessions.find((session) => session.id === agreed);
      const released = lab.node
        .get(SessionRecorders)
        .get(agreed)
        ?.projection.receipts.filter((receipt) => receipt.schema === 'CohortResult')
        .at(-1);

      // `endedAt` survived the restart through `0.2.4` while `end` did not, and a
      // row that reported a duration for a session it said had no answer is the
      // pair this holds together.
      expect(released).toBeDefined();
      expect(row?.endedAt).toBe(released?.at.toISOString());
      expect(new Date(row?.endedAt ?? 0).getTime()).toBeLessThan(restartedAt);
    });

    it('reports the stop an operator recorded before the restart', async () => {
      const list = await sessionList(lab);
      const row = list.sessions.find((session) => session.id === declined);

      expect(row?.stoppedAt).toBeDefined();
      // And the registry answers the filing rule the same way it did before the
      // Pod went down: a stopped session admits nothing new under its id.
      expect(lab.node.get(SessionRecorders).stopped(declined)).toBe(true);
    });
  });
});
