import {
  type FakeIdentityProvider,
  LAB_A_DATASET,
  LAB_B_DATASET,
  PHARMA_BRIEF,
  startIdentityProvider,
} from '@cohort-agent/node/testing';
import type { PublicNodeStatus, SessionList, SessionReceiptStream } from '@cohort-agent/schemas';
import { type Browser, type BrowserContext, chromium, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { operator } from '../src/copy/operator';
import { fill } from '../src/lib/product/compose';
import { type Stand, startStand } from './stand';

/**
 * Starting, watching, stopping and re-running a session from the console, in a
 * real browser against real nodes (ADR-010 §5.1, SUP-1403 endpoints, SUP-1420
 * mount).
 *
 * The production dashboard server, the sponsor's own node with its signed study
 * brief, two laboratories whose packs the sponsor approves, and a provider that
 * runs the authorization code flow. A browser does what an operator does: signs
 * in, chooses the question, starts, reads the room, stops, and asks the same
 * question again.
 *
 * What makes it worth the minutes it costs is the claim the screen cannot make on
 * its own: **the session on screen is a session the node minted, signed and is
 * running.** Every assertion below is paired — what the browser shows, and what
 * `GET /internal/console/sessions` and that session's own receipt store say a
 * moment later — because a console that drew a convincing *Running · s-01J…* over
 * a node that had started nothing would be the one failure on this surface nobody
 * could catch by looking.
 *
 * The refusals are here for the same reason: a viewer refused **at the node**,
 * and the bootstrap session refused as a state rather than as a screen that had
 * gone stale. Both are the node's answers and both have to arrive as something a
 * person can act on rather than as "something went wrong".
 *
 * What it deliberately does not assert is what the act *produced*. Asking two
 * laboratories directly is a question this form can build and the node will sign,
 * and how far the arc behind it gets is the handshake's and the agent's —
 * `apps/node`'s own `console-sessions.e2e.spec.ts` drives that whole arc, with the
 * Clinic's notes and a deterministic model, and a second copy of it here would be
 * two suites asserting one thing. This one is about the console: the question, the
 * id, the room, the end, and the next question.
 */
describe('sessions on the node, from the console', () => {
  let idp: FakeIdentityProvider;
  let stand: Stand;
  let browser: Browser;
  let context: BrowserContext;
  let page: Page;
  /** The ids this suite started, in the order it started them. */
  const minted: string[] = [];

  const CLIENT_SECRET = 'the-dashboards-own-secret';
  const PROVIDER = 'Pharma identity';

  beforeAll(async () => {
    idp = await startIdentityProvider({ displayName: PROVIDER, clientSecret: CLIENT_SECRET });
    stand = await startStand({
      /* The sponsor is the organization whose console is driven: a session is
         started on the node that asks. The two laboratories are peers its pack
         approves, which is what makes "ask two laboratories" a question this
         form can build at all. */
      organizations: ['pharma', 'lab-a', 'lab-b'],
      viewer: 'pharma',
      subscribeTo: [],
      cohort: {
        studyBriefs: { pharma: PHARMA_BRIEF },
        datasets: { 'lab-a': LAB_A_DATASET, 'lab-b': LAB_B_DATASET },
        identityProviders: { pharma: idp.pack },
        oidcClientSecrets: { pharma: CLIENT_SECRET },
      },
      oidc: { clientSecret: CLIENT_SECRET },
    });
    browser = await chromium.launch();
    context = await browser.newContext({ viewport: { width: 1600, height: 1000 }, colorScheme: 'light' });
    page = await context.newPage();
  }, 300_000);

  afterAll(async () => {
    /* The act runs off the request, so the nodes are not torn down mid-handshake:
       the driver holds the promise exactly so a shutdown can wait on it. */
    await stand?.cohort.peer('pharma').driver.opening;
    await context?.close();
    await browser?.close();
    await stand?.close();
    await idp?.close();
  }, 180_000);

  const signInAs = async (role: 'officer' | 'operator' | 'viewer', landing: string): Promise<void> => {
    /* Off the product first. The Session Room holds an open `/api/product`
       stream, and a navigation to the logout route while one is in flight is
       answered `net::ERR_ABORTED` by Chromium rather than followed — a blank page
       closes the stream, and the sign-in below is then the only navigation in
       flight. */
    await page.goto('about:blank');
    await page.goto(`${stand.url}/auth/logout`, { waitUntil: 'domcontentloaded' });
    await context.clearCookies();
    idp.signInAs({ roles: [role], name: `${role} of Pharma`, preferredUsername: role });
    await page.goto(`${stand.url}${landing}`, { waitUntil: 'domcontentloaded' });
    await page.getByRole('link', { name: fill(operator.signIn.action, { provider: PROVIDER }) }).click();
    await page.waitForURL((url) => !url.pathname.startsWith('/sign-in'), { timeout: 30_000 });
  };

  /** What this node holds, straight from the node. */
  const onTheNode = async (): Promise<SessionList> => {
    const token = await idp.token({ roles: ['viewer'] });
    const response = await fetch(`${stand.viewer.nodeOrigin}/internal/console/sessions`, {
      headers: { accept: 'application/json', authorization: `Bearer ${token}` },
    });
    expect(response.status).toBe(200);
    return (await response.json()) as SessionList;
  };

  /**
   * The rail of the session in force, as the Session Room reads it.
   *
   * `GET /internal/session/receipts` is about the newest session this node has
   * written a receipt in, which after a start is the session that was just
   * started — so this is both "what the room shows" and "what was filed under that
   * id", which on this surface is deliberately the same question.
   */
  const railOnTheNode = async (): Promise<SessionReceiptStream> => {
    const token = await idp.token({ roles: ['viewer'] });
    const response = await fetch(`${stand.viewer.nodeOrigin}/internal/session/receipts`, {
      headers: { accept: 'application/json', authorization: `Bearer ${token}` },
    });
    expect(response.status).toBe(200);
    return (await response.json()) as SessionReceiptStream;
  };

  /** What this node's gate publishes to anybody — where a stopped session is dated. */
  const publishedStatus = async (): Promise<PublicNodeStatus> => {
    const response = await fetch(`${stand.viewer.gateOrigin}/public/status`);
    expect(response.status).toBe(200);
    return (await response.json()) as PublicNodeStatus;
  };

  describe('an operator starts a session with two laboratories', () => {
    it('opens the form on the catalogue the node is running against', async () => {
      await signInAs('operator', '/console/sessions');

      expect(new URL(page.url()).pathname).toBe('/console/sessions');
      /* This node carries a brief, so the screen is the form and says nothing
         about a deployment that states none (SUP-1454). */
      await expect(page.getByText(operator.sessions.noBriefNote).count()).resolves.toBe(0);
      await page.getByRole('button', { name: operator.sessions.start }).click();
      await page.getByRole('heading', { name: operator.sessions.parameters }).waitFor({ timeout: 30_000 });

      /* Every option is one the signed set admits: the classes the entity set
         declares, the output kinds a permit policy of the set in force names, and
         the peers the pack approves (ADR-010 §5.1). */
      await expect(page.getByRole('checkbox', { name: 'dx.c50' }).isChecked()).resolves.toBe(true);
      await expect(page.getByRole('radio', { name: 'range' }).isChecked()).resolves.toBe(true);
      await expect(page.getByRole('radio', { name: 'psi-cardinality' }).count()).resolves.toBe(1);
      await expect(page.getByRole('checkbox', { name: 'Lab C' }).count()).resolves.toBe(1);

      // The floor is stated and not asked: no field for it, because the node
      // takes no such parameter.
      await page.getByText(operator.sessions.minimumNote, { exact: false }).waitFor({ timeout: 15_000 });
      await expect(page.getByRole('spinbutton').count()).resolves.toBe(0);
    });

    it('says what the node would refuse before the control is pressed', async () => {
      await page.getByRole('checkbox', { name: 'Clinic' }).uncheck();

      await page.getByText(operator.sessions.missing.peers ?? '', { exact: true }).waitFor({ timeout: 15_000 });
      await expect(page.getByRole('button', { name: operator.sessions.launch }).isDisabled()).resolves.toBe(true);
    });

    it('mints s-<ulid>, signs the parameters and answers with whom it asks', async () => {
      const before = (await onTheNode()).sessions.length;
      await page.getByRole('checkbox', { name: 'Lab A' }).check();
      await page.getByRole('checkbox', { name: 'Lab B' }).check();
      await page.getByRole('button', { name: operator.sessions.launch }).click();

      // The id is the node's and the screen says which one, because a session a
      // reader cannot name is a session they cannot fetch the receipts of.
      await page.getByText(/Your node minted s-/).waitFor({ timeout: 90_000 });
      await expect(page.getByText(/is asking Lab A, Lab B/).isVisible()).resolves.toBe(true);

      const list = await onTheNode();
      expect(list.sessions.length).toBe(before + 1);
      const started = list.sessions[0];
      expect(started?.id).toMatch(/^s-[0-9A-HJKMNP-TV-Z]{26}$/);
      // Not the bootstrap one: a console-started session is one of its own.
      expect(started?.id).not.toBe(stand.viewer.sessionId);
      expect(started?.parametersHash).toMatch(/^sha256\//);
      minted.push(started?.id ?? '');

      const rail = await railOnTheNode();
      expect(rail.sessionId).toBe(started?.id);
      expect(rail.receipts.map((receipt) => receipt.name)).toContain('session.started');
    });

    /**
     * *Ask the same question again*, pressed while the first act is still in
     * flight (CTO review of PR #132).
     *
     * A node runs one act at a time, so this is the refusal an operator meets
     * first and most often — and a re-run has **no draft behind it**, because it
     * asks the parameters this screen already asked with. Landing its refusal on
     * the form left the screen with no form to land in, no running card and no
     * start, and only a browser reload recovered it.
     *
     * Two answers are possible here and the test picks neither: the node refuses
     * the second act, or the first one had finished and it minted a second
     * session. What was broken is the same either way and is what this pins — that
     * the page is still a page afterwards, with every control that was on it
     * before.
     */
    it('leaves the screen usable when the node declines a re-run', async () => {
      const before = (await onTheNode()).sessions.map((session) => session.id);
      await page.getByRole('button', { name: operator.sessions.rerunAction }).click();

      await page.getByRole('heading', { name: operator.sessions.running }).waitFor({ timeout: 90_000 });
      await page.getByRole('button', { name: operator.sessions.start }).waitFor({ timeout: 30_000 });
      await page.getByRole('button', { name: operator.sessions.stop }).waitFor({ timeout: 15_000 });
      await expect
        .poll(async () => await page.getByRole('button', { name: operator.sessions.rerunAction }).isEnabled(), {
          timeout: 30_000,
        })
        .toBe(true);

      /* Whatever the node did with it, the list is the record of it — so the suite
         takes the ids from there rather than from which answer it assumed. */
      for (const session of (await onTheNode()).sessions) {
        if (!before.includes(session.id) && session.parametersHash !== undefined) minted.push(session.id);
      }
    });
  });

  describe('stopping it', () => {
    /**
     * The session the running card is about: the newest one this screen started.
     *
     * Read back rather than remembered, because the test above may have minted one
     * — `about` in `LiveSessions` follows the last start either way, so this is
     * what the card and the stop are about.
     */
    const subject = (): string => minted.at(-1) ?? '';

    it('asks first, and says what the stop closes', async () => {
      /* The act runs off the request and a node runs one at a time, so the suite
         waits for the handshakes this start opened before it ends the session and
         asks the same question again — exactly what an operator waiting for the
         Session Room to settle would do. The test above deliberately did not
         wait, which is the whole point of it. */
      await stand.cohort.peer('pharma').driver.opening;
      await page.getByRole('button', { name: operator.sessions.stop }).click();

      await page.getByRole('heading', { name: operator.sessions.stopTitle }).waitFor({ timeout: 15_000 });
      await page.getByText(operator.sessions.stopNote, { exact: true }).waitFor();
      // The officer applies; the node signs (ADR-010 §2.6).
      await page.getByText(operator.sessions.stopConfirmNote, { exact: true }).waitFor();
    });

    it('writes session.stopped and admits nothing new under that id', async () => {
      const stopped = subject();
      await page.getByRole('button', { name: operator.sessions.stopConfirm }).click();

      await expect
        .poll(async () => (await onTheNode()).sessions.find((s) => s.id === stopped)?.stoppedAt, { timeout: 60_000 })
        .toBeDefined();

      // Filed in that session's own store, which is the rail the room reads.
      const rail = await railOnTheNode();
      expect(rail.sessionId).toBe(stopped);
      expect(rail.receipts.map((receipt) => receipt.name)).toContain('session.stopped');

      /* And published as stopped, which is what keeps new traffic out: after
         `session.stopped` nothing new is admitted or sent under the id, and a
         caller that names it in a later hello re-handshakes into a session of its
         own (ADR-010 §5.1). */
      const published = await publishedStatus();
      expect(published.sessions?.find((session) => session.id === stopped)?.stoppedAt).toBeDefined();
    });
  });

  describe('running it again', () => {
    /** A re-run is a new session with parameters of its own; nothing reopens one. */
    it('mints a second id and leaves the first one stopped', async () => {
      const stopped = minted.at(-1) ?? '';
      const before = (await onTheNode()).sessions.length;
      await page.getByRole('button', { name: operator.sessions.rerunAction }).click();

      await page.getByText(/Your node minted s-/).waitFor({ timeout: 90_000 });
      await expect.poll(async () => (await onTheNode()).sessions.length, { timeout: 60_000 }).toBe(before + 1);
      const list = await onTheNode();
      const again = list.sessions[0];
      expect(again?.id).toMatch(/^s-[0-9A-HJKMNP-TV-Z]{26}$/);
      expect(again?.id).not.toBe(stopped);
      // The same question, so the same hash — and a different session.
      expect(again?.parametersHash).toBe(list.sessions.find((s) => s.id === stopped)?.parametersHash);
      expect(list.sessions.find((s) => s.id === stopped)?.stoppedAt).toBeDefined();
      minted.push(again?.id ?? '');
    });

    /**
     * What is running is the node's answer, not something the screen remembers.
     *
     * A reload is the test of that, and it is the difference between a card drawn
     * from the list and a stage: an operator who reopens the console — or who was
     * never the person who pressed Start — has to see the session that is running
     * and be able to end it.
     *
     * And the half that does **not** survive, which is the honest consequence of
     * what the node serves: a session's parameters are published as a hash and not
     * as a document, so there is nothing for a reloaded screen to ask again. A
     * re-run control after a reload would be re-running the brief under another
     * session's name (SUP-1420).
     */
    it('survives a reload, and the re-run does not', async () => {
      await page.reload({ waitUntil: 'domcontentloaded' });

      await page.getByRole('heading', { name: operator.sessions.running }).waitFor({ timeout: 60_000 });
      await page.getByRole('button', { name: operator.sessions.stop }).waitFor({ timeout: 15_000 });
      // And the next question is still offered beside it.
      await page.getByRole('button', { name: operator.sessions.start }).waitFor({ timeout: 15_000 });
      await expect(page.getByRole('button', { name: operator.sessions.rerunAction }).count()).resolves.toBe(0);
    });

    /**
     * The Session Room shows the session under its own id.
     *
     * The room is the room of the session the node reports as in force — the
     * newest one it has written a receipt in — so after a re-run it is the id that
     * re-run minted, which is what a reader merges that bundle by.
     */
    it('is the session the Session Room is showing, under that id', async () => {
      await page.goto(`${stand.url}/`, { waitUntil: 'domcontentloaded' });

      await expect
        .poll(async () => await page.getByText(minted.at(-1) ?? '', { exact: false }).count(), { timeout: 60_000 })
        .toBeGreaterThan(0);
    });
  });

  /**
   * The session this deployment falls back to, which cannot end (ADR-010 §5.1).
   *
   * Everything not bound to an exchange keeps filing into it, so stopping it
   * would close every agreement held under it, publish it as stopped and then go
   * on writing into it. The node refuses with 409 `bootstrap-session`; the row
   * says so before the control is drawn, which is the node's own `stoppable` and
   * not this console's guess at which id that is.
   */
  describe('the bootstrap session', () => {
    it('is served as not stoppable, and the node refuses a stop of it anyway', async () => {
      const row = (await onTheNode()).sessions.find((session) => session.id === stand.viewer.sessionId);
      expect(row?.stoppable).toBe(false);

      const response = await fetch(
        `${stand.viewer.nodeOrigin}/internal/console/sessions/${stand.viewer.sessionId}/stop`,
        {
          method: 'POST',
          headers: { authorization: `Bearer ${await idp.token({ roles: ['operator'] })}` },
        },
      );
      expect(response.status).toBe(409);
      await expect(response.json()).resolves.toMatchObject({ status: 'bootstrap-session' });
    });
  });

  describe('a viewer', () => {
    it('reads the list, is offered no start, and is refused at the node', async () => {
      await signInAs('viewer', '/console/sessions');
      await page.getByRole('heading', { name: operator.sessions.title, level: 1 }).waitFor({ timeout: 30_000 });

      await expect(page.getByRole('button', { name: operator.sessions.start }).count()).resolves.toBe(0);
      await page
        .getByText(fill(operator.sessions.startNote, { role: 'viewer' }), { exact: true })
        .waitFor({ timeout: 15_000 });

      /* The screen not drawing the control is a convenience; the enforcement
         point is the node, and it answers the same request 403 with the role the
         route needs on it (ADR-010 §1.4). */
      const response = await fetch(`${stand.viewer.nodeOrigin}/internal/console/sessions`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${await idp.token({ roles: ['viewer'] })}`,
        },
        body: JSON.stringify({}),
      });
      expect(response.status).toBe(403);
      await expect(response.json()).resolves.toMatchObject({ reason: 'role', requiredRole: 'operator' });
    });

    /**
     * The session the re-run above left running, read by somebody who may not end
     * it (SUP-1443).
     *
     * The card is a fact about the node and a viewer reads it: the session is
     * running whoever is looking, and the Session Room it opens is a read. The
     * **stop** is the same `sessions.run` the start is, and this screen drew the
     * button anyway — gated on the session's own `stoppable` and never on the
     * role. Pressing it did nothing, and the node answered the same request 403.
     *
     * So both halves are asserted here, on one session: what the screen draws,
     * and what the node answers a stop of that very id.
     */
    it('reads the running card, is offered no stop, and is refused that stop at the node', async () => {
      const running = minted.at(-1) ?? '';
      expect((await onTheNode()).sessions.find((session) => session.id === running)?.stoppedAt).toBeUndefined();

      await page.getByRole('heading', { name: operator.sessions.running }).waitFor({ timeout: 30_000 });
      await page.getByRole('link', { name: operator.sessions.open }).waitFor({ timeout: 15_000 });
      await expect(page.getByRole('button', { name: operator.sessions.stop }).count()).resolves.toBe(0);
      await page
        .getByText(fill(operator.sessions.stopRole, { role: 'viewer' }), { exact: true })
        .waitFor({ timeout: 15_000 });

      const response = await fetch(`${stand.viewer.nodeOrigin}/internal/console/sessions/${running}/stop`, {
        method: 'POST',
        headers: { authorization: `Bearer ${await idp.token({ roles: ['viewer'] })}` },
      });
      expect(response.status).toBe(403);
      await expect(response.json()).resolves.toMatchObject({ reason: 'role', requiredRole: 'operator' });

      // And the refused stop left the session exactly as it was.
      expect((await onTheNode()).sessions.find((session) => session.id === running)?.stoppedAt).toBeUndefined();
    });

    it('started nothing: every console-started row is one the operator started', async () => {
      const started = (await onTheNode()).sessions.filter((session) => session.parametersHash !== undefined);

      expect(started.length).toBeGreaterThanOrEqual(2);
      // Every one of them is a session this suite's operator started, and the
      // viewer's refused start added none.
      expect(started.map((session) => session.id).sort()).toEqual([...minted].sort());
    });
  });
});
