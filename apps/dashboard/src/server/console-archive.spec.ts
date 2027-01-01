import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { DashboardConfig } from './config';
import { EXPORT_TIMEOUT_MS, IMPORT_TIMEOUT_MS, importArchive, readArchive } from './console-archive';
import { NodeRefused } from './node-source';

/**
 * The archive relay and the two routes it serves (ADR-010 §3.7, SUP-1429).
 *
 * Driven end to end, in a browser, against a real node that really exports and
 * really imports (`e2e/console-archive.spec.ts`). What is here is what that suite
 * cannot show without a second deployment per case: the query parameter the
 * private half is asked for with, the four refusals each relay keeps whole, and
 * the one property the whole feature rests on — **the archive's bytes are not
 * re-serialised on the way through**. A Zod round-trip in this container would put
 * this build's schema between the node that signed a document and the node that
 * will verify it, and the field this build does not know about is the field an
 * archive would cross the wire without.
 */
const CONFIG: DashboardConfig = {
  nodeUrl: 'http://127.0.0.1:8081',
  gateUrl: 'http://127.0.0.1:8080',
  peerStatusUrls: [],
  order: [],
  pollIntervalMs: 1_000,
  requestTimeoutMs: 2_000,
};

const TOKEN = 'ey.an-officers-access-token';

/** An archive with a field no schema in this repository declares. */
const ARCHIVE_TEXT = JSON.stringify({
  version: '1',
  organization: 'clinic',
  somethingThisBuildHasNeverHeardOf: { nested: [1, 2, 3] },
});

const answering = (status: number, body: unknown, init?: ResponseInit): typeof fetch =>
  (async () =>
    new Response(typeof body === 'string' ? body : JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
      ...init,
    })) as never;

describe('the archive, out of the node', () => {
  it('asks for the published half with no query parameter at all', async () => {
    const asked: string[] = [];
    const fetcher = (async (input: URL) => {
      asked.push(input.toString());
      return new Response(ARCHIVE_TEXT, { status: 200 });
    }) as never as typeof fetch;

    await readArchive(CONFIG, TOKEN, false, fetcher);
    expect(asked).toEqual(['http://127.0.0.1:8081/internal/console/export']);
  });

  it('asks for the private store by the one parameter the node reads', async () => {
    const asked: string[] = [];
    const fetcher = (async (input: URL) => {
      asked.push(input.toString());
      return new Response(ARCHIVE_TEXT, { status: 200 });
    }) as never as typeof fetch;

    await readArchive(CONFIG, TOKEN, true, fetcher);
    expect(asked).toEqual(['http://127.0.0.1:8081/internal/console/export?includePrivate=true']);
  });

  it('carries the person’s own access token, which is what the receipt hashes', async () => {
    let sent: string | null = null;
    const fetcher = (async (_input: URL, init: RequestInit) => {
      sent = new Headers(init.headers).get('authorization');
      return new Response(ARCHIVE_TEXT, { status: 200 });
    }) as never as typeof fetch;

    await readArchive(CONFIG, TOKEN, false, fetcher);
    expect(sent).toBe(`Bearer ${TOKEN}`);
  });

  /**
   * The property the feature rests on.
   *
   * Every document in an archive is its own evidence and its signatures are
   * checked over canonical text on the far side. A relay that parsed and
   * re-serialised would be a third party between the two nodes — and a `.strict()`
   * schema of an older build would refuse, while a looser one would silently drop.
   * So the bytes that reach the browser are the bytes the node wrote.
   */
  it('hands back the node’s own bytes, including a field no schema here declares', async () => {
    const read = await readArchive(CONFIG, TOKEN, false, answering(200, ARCHIVE_TEXT));
    expect('response' in read).toBe(true);
    if (!('response' in read)) return;
    await expect(read.response.text()).resolves.toBe(ARCHIVE_TEXT);
  });

  /**
   * 403 `stale-auth` on the private half — the one refusal of a **read** on this
   * surface that may not be folded into "absent".
   *
   * It is the node asking an officer to prove who they are again, and it is the
   * answer the screen has a next step for. The role travels with it, which is
   * what tells this relay it is about the act and not about the token.
   */
  it('keeps a stale-auth refusal of the private half whole, rather than calling it absent', async () => {
    const read = await readArchive(
      CONFIG,
      TOKEN,
      true,
      answering(403, { status: 'forbidden', reason: 'stale-auth', requiredRole: 'officer', role: 'officer' }),
    );
    expect(read).toEqual({
      refused: { status: 'forbidden', reason: 'stale-auth', requiredRole: 'officer', http: 403 },
    });
  });

  /** A deployment whose pack names no provider holds no applied state at all. */
  it('relays the 404 of a deployment that exports nothing', async () => {
    const read = await readArchive(
      CONFIG,
      TOKEN,
      false,
      answering(404, { status: 'no-identity-provider', reason: 'this organization pack names no provider' }),
    );
    expect(read).toMatchObject({ refused: { status: 'no-identity-provider', http: 404 } });
  });

  /**
   * A token the node will not accept is the door, not a panel.
   *
   * A 403 that names **no** role is about the person rather than about the act,
   * and the same `NodeRefused` every read on this surface throws is what sends
   * the browser to the sign-in page.
   */
  it('throws the door for a token the node refuses outright', async () => {
    await expect(readArchive(CONFIG, TOKEN, false, answering(403, { reason: 'no-role' }))).rejects.toBeInstanceOf(
      NodeRefused,
    );
    await expect(readArchive(CONFIG, TOKEN, false, answering(401, { reason: 'expired' }))).rejects.toBeInstanceOf(
      NodeRefused,
    );
  });

  /**
   * An archive the node could not assemble, which is not a node that went quiet
   * (SUP-1449).
   *
   * The node answers its own 500 with the part of the assembly that failed and a
   * sentence naming what is still there. `unavailable` would say the opposite of
   * all three: that nothing was heard from the node, and that the next step is to
   * re-read. So the status is relayed as the node's, and the sentence with it —
   * it is the only thing on this screen an officer whose private archive will not
   * come can act on.
   */
  it('relays an archive the node could not assemble as the node\u2019s own failure', async () => {
    const read = await readArchive(
      CONFIG,
      TOKEN,
      true,
      answering(500, {
        status: 'archive-failed',
        field: 'private',
        reason:
          'this deployment could not assemble the private store of its state archive; the published archive is unaffected',
      }),
    );
    expect(read).toEqual({
      refused: {
        status: 'archive-failed',
        field: 'private',
        reason:
          'this deployment could not assemble the private store of its state archive; the published archive is unaffected',
        http: 500,
      },
    });
  });

  it('is unavailable, and not empty, when the node does not answer', async () => {
    const failing: typeof fetch = (async () => {
      throw new Error('ECONNREFUSED');
    }) as never;
    await expect(readArchive(CONFIG, TOKEN, false, failing)).resolves.toEqual({
      refused: { status: 'unavailable', http: 503 },
    });
  });
});

describe('the archive, back into the node', () => {
  const imported = {
    generation: 5,
    previousGeneration: 0,
    trustGeneration: 2,
    previousTrustGeneration: 0,
    policyHash: 'sha256/gjQS0erLZ5ViIOUylZ8BBGAwV8iHBIY8o4580Yj9qBI',
    previousHash: 'sha256/baBjNSjeqgFE57BYMV8LdT7AuUUWOnK_lqDRgYD53g0',
    source: { organization: 'clinic', generation: 4, hostname: 'clinic.conf-apps.example.test' },
    adoptedKeys: ['5f46a0c7e1b9d24f83500d7e2a91c3b8'],
    receiptSpanId: 'a91c3b85f46a0c7e',
  };

  it('posts the document to the import route and parses the answer', async () => {
    const asked: string[] = [];
    const fetcher = (async (input: URL, init: RequestInit) => {
      asked.push(`${String(init.method)} ${input.toString()}`);
      return new Response(JSON.stringify(imported), { status: 200 });
    }) as never as typeof fetch;

    const written = await importArchive(CONFIG, TOKEN, JSON.parse(ARCHIVE_TEXT), fetcher);
    expect(asked).toEqual(['POST http://127.0.0.1:8081/internal/console/import']);
    expect(written).toEqual({ document: imported });
  });

  /**
   * 422 `field: officer` — the refusal this route exists to be readable about.
   *
   * It arrives as `status: 'archive-refused'`, which is not one of the statuses
   * this relay names, and it has to land on `uncheckable` all the same: that is
   * the panel that renders the node's own sentence and the field beside it. A
   * refusal the relay did not recognise collapsing into "the node did not answer"
   * would lose the one sentence an officer can act on.
   */
  it('relays an archive another officer signed as the field the node named', async () => {
    const written = await importArchive(
      CONFIG,
      TOKEN,
      {},
      answering(422, {
        status: 'archive-refused',
        field: 'officer',
        reason: 'generation 0 of this archive does not verify against the officer key of the pack this node runs with',
      }),
    );
    expect(written).toEqual({
      refused: {
        status: 'uncheckable',
        field: 'officer',
        reason: 'generation 0 of this archive does not verify against the officer key of the pack this node runs with',
        http: 422,
      },
    });
  });

  it('relays the step-up the import route carries, with the role on it', async () => {
    const written = await importArchive(
      CONFIG,
      TOKEN,
      {},
      answering(403, { status: 'forbidden', reason: 'stale-auth', requiredRole: 'officer', role: 'officer' }),
    );
    expect(written).toMatchObject({ refused: { status: 'forbidden', reason: 'stale-auth', http: 403 } });
  });

  /**
   * The node's own 413, which is the opposite fact from a lost answer
   * (SUP-1446).
   *
   * An archive over `JSON_BODY_LIMIT` is refused by the node's body parser before
   * a line of the import runs, in Nest's own shape with no `status` of the node's
   * on it — so the code is what names it, and the message is what the screen
   * prints. Folded into `unavailable` it would have told an officer that an
   * import which was never parsed may have landed.
   */
  it('relays a body the node refused for its size as refused for its size', async () => {
    const written = await importArchive(
      CONFIG,
      TOKEN,
      {},
      answering(413, { statusCode: 413, message: 'request entity too large', error: 'Payload Too Large' }),
    );
    expect(written).toEqual({
      refused: { status: 'too-large', reason: 'request entity too large', http: 413 },
    });
  });

  /**
   * An answer that was lost is the one case the screen may not read as "nothing
   * happened": an import whose answer never came back may have landed, and the
   * only honest next step is to read which generation is in force.
   */
  it('is unavailable when the node does not answer, which the screen re-reads on', async () => {
    const failing: typeof fetch = (async () => {
      throw new Error('socket hang up');
    }) as never;
    await expect(importArchive(CONFIG, TOKEN, {}, failing)).resolves.toEqual({
      refused: { status: 'unavailable', http: 503 },
    });
  });

  /**
   * The import gets a ceiling of its own, and the reason is the work: it holds
   * every key to its thumbprint, checks every record's signature, walks both
   * chains and loads every generation's set through the loader a start uses. An
   * apply's thirty seconds would report *the node did not sign it* about an
   * archive that was being verified.
   */
  it('gives the node longer than an apply gets', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    try {
      await importArchive(CONFIG, TOKEN, {}, answering(200, imported));
      await readArchive(CONFIG, TOKEN, false, answering(200, ARCHIVE_TEXT));

      expect(timeout.mock.calls.map(([ms]) => ms)).toEqual([IMPORT_TIMEOUT_MS, EXPORT_TIMEOUT_MS]);
      // An export is one read of the claim; an import is a verification of it.
      expect(IMPORT_TIMEOUT_MS).toBeGreaterThan(EXPORT_TIMEOUT_MS);
    } finally {
      timeout.mockRestore();
    }
  });
});

/**
 * The two routes themselves, with a session this process holds and a node that is
 * a `fetch` stub.
 *
 * Worth driving rather than trusting to the e2e for two answers the browser never
 * shows: the `content-disposition` that makes a browser save the archive instead
 * of rendering a megabyte of base64, and the 400 a body this container could not
 * read as JSON at all gets — which is neither the node's fault nor this server's.
 */
describe('the relay routes', () => {
  const PROVIDER = {
    issuer: 'https://clinic-idp.conf-apps.example.test/realms/clinic',
    clientId: 'cohort-agent',
    displayName: 'Clinic identity',
    roleClaim: '/roles',
    roles: { officer: 'officer', operator: 'operator', viewer: 'viewer' },
    audienceClaim: 'aud',
  };

  let cookie: string | undefined;
  const realFetch = globalThis.fetch;

  beforeEach(async () => {
    process.env.COHORT_NODE_URL = CONFIG.nodeUrl;
    process.env.COHORT_GATE_URL = CONFIG.gateUrl;
    const { createSession, forgetAllSessions } = await import('./session');
    forgetAllSessions();
    cookie = createSession({
      subject: 'sub-1',
      tokens: { accessToken: TOKEN, idToken: 'ey.id', expiresAt: Date.now() + 300_000 },
    }).id;
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
    vi.resetModules();
    vi.unstubAllGlobals();
  });

  /** The node, answering the provider read every request makes and one route. */
  const node = (route: (url: URL, init?: RequestInit) => Response): void => {
    globalThis.fetch = (async (input: URL | string | Request, init?: RequestInit) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);
      if (url.pathname === '/internal/console/identity-provider') {
        return new Response(JSON.stringify(PROVIDER), { status: 200 });
      }
      return route(url, init);
    }) as never;
  };

  const withCookie = async (): Promise<void> => {
    const { SESSION_COOKIE } = await import('./session');
    vi.doMock('next/headers', () => ({
      cookies: async () => ({ get: (name: string) => (name === SESSION_COOKIE ? { value: cookie } : undefined) }),
    }));
  };

  it('serves the archive as a file a browser saves, with the node’s own bytes', async () => {
    await withCookie();
    node(() => new Response(ARCHIVE_TEXT, { status: 200 }));
    const { GET } = await import('../app/api/console/export/route');

    const answer = await GET(new Request('https://console.example.test/api/console/export'));

    expect(answer.status).toBe(200);
    expect(answer.headers.get('content-disposition')).toMatch(
      /^attachment; filename="cohort-agent-archive-\d{4}-\d{2}-\d{2}\.json"$/,
    );
    expect(answer.headers.get('cache-control')).toBe('no-store');
    await expect(answer.text()).resolves.toBe(ARCHIVE_TEXT);
  });

  /**
   * The two files differ in one invisible way and one of them is a file of
   * bearer credentials, so which one it is belongs in the name a Downloads
   * folder shows.
   */
  it('names the private archive differently, and asks the node for it', async () => {
    await withCookie();
    const asked: string[] = [];
    node((url) => {
      asked.push(url.toString());
      return new Response(ARCHIVE_TEXT, { status: 200 });
    });
    const { GET } = await import('../app/api/console/export/route');

    const answer = await GET(new Request('https://console.example.test/api/console/export?includePrivate=true'));

    expect(asked).toEqual(['http://127.0.0.1:8081/internal/console/export?includePrivate=true']);
    expect(answer.headers.get('content-disposition')).toContain('with-private-store.json');
  });

  /** Anything other than the node's own `true` is the published archive. */
  it('asks for the published archive for any value the node would not read as true', async () => {
    await withCookie();
    const asked: string[] = [];
    node((url) => {
      asked.push(url.toString());
      return new Response(ARCHIVE_TEXT, { status: 200 });
    });
    const { GET } = await import('../app/api/console/export/route');

    await GET(new Request('https://console.example.test/api/console/export?includePrivate=yes'));
    expect(asked).toEqual(['http://127.0.0.1:8081/internal/console/export']);
  });

  it('relays the node’s refusal of the private half with its status and its body', async () => {
    await withCookie();
    node(
      () =>
        new Response(JSON.stringify({ status: 'forbidden', reason: 'stale-auth', requiredRole: 'officer' }), {
          status: 403,
        }),
    );
    const { GET } = await import('../app/api/console/export/route');

    const answer = await GET(new Request('https://console.example.test/api/console/export?includePrivate=true'));

    expect(answer.status).toBe(403);
    await expect(answer.json()).resolves.toMatchObject({ reason: 'stale-auth', requiredRole: 'officer' });
    expect(answer.headers.get('content-disposition')).toBeNull();
  });

  it('answers the door, and not a panel, for a session this process does not hold', async () => {
    cookie = 'a-cookie-nobody-issued';
    await withCookie();
    node(() => new Response('{}', { status: 200 }));
    const { GET } = await import('../app/api/console/export/route');

    const answer = await GET(new Request('https://console.example.test/api/console/export'));
    expect(answer.status).toBe(401);
    await expect(answer.json()).resolves.toEqual({ status: 'unauthorized', reason: 'no-session' });
  });

  it('forwards an imported archive and relays what the node answered', async () => {
    await withCookie();
    const bodies: string[] = [];
    node((_url, init) => {
      bodies.push(String(init?.body));
      return new Response(
        JSON.stringify({
          generation: 5,
          previousGeneration: 0,
          trustGeneration: 2,
          previousTrustGeneration: 0,
          policyHash: 'sha256/gjQS0erLZ5ViIOUylZ8BBGAwV8iHBIY8o4580Yj9qBI',
          previousHash: 'sha256/baBjNSjeqgFE57BYMV8LdT7AuUUWOnK_lqDRgYD53g0',
          source: { organization: 'clinic', generation: 4 },
          adoptedKeys: [],
          receiptSpanId: 'a91c3b85f46a0c7e',
        }),
        { status: 200 },
      );
    });
    const { POST } = await import('../app/api/console/import/route');

    const answer = await POST(
      new Request('https://console.example.test/api/console/import', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: ARCHIVE_TEXT,
      }),
    );

    expect(answer.status).toBe(200);
    // The field no schema here declares survived the round trip to the node.
    expect(JSON.parse(bodies[0] ?? '{}')).toHaveProperty('somethingThisBuildHasNeverHeardOf');
    await expect(answer.json()).resolves.toMatchObject({ generation: 5 });
  });

  it('relays the 422 the node names the officer in', async () => {
    await withCookie();
    node(
      () =>
        new Response(JSON.stringify({ status: 'archive-refused', field: 'officer', reason: 'another officer' }), {
          status: 422,
        }),
    );
    const { POST } = await import('../app/api/console/import/route');

    const answer = await POST(
      new Request('https://console.example.test/api/console/import', { method: 'POST', body: '{}' }),
    );

    expect(answer.status).toBe(422);
    await expect(answer.json()).resolves.toMatchObject({ field: 'officer', reason: 'another officer' });
  });

  /** Nothing about a body that is not JSON is the node's fault or this server's. */
  it('answers 400 for a body it could not read as JSON at all', async () => {
    await withCookie();
    let reached = false;
    node(() => {
      reached = true;
      return new Response('{}', { status: 200 });
    });
    const { POST } = await import('../app/api/console/import/route');

    const answer = await POST(
      new Request('https://console.example.test/api/console/import', {
        method: 'POST',
        body: 'PK\u0003\u0004not json',
      }),
    );

    expect(answer.status).toBe(400);
    expect(reached).toBe(false);
  });
});
