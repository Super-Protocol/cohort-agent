import { afterEach, describe, expect, it, vi } from 'vitest';

import { downloadRefusalOf, exportArchive } from './console-client';

/**
 * The browser's half of the archive download (SUP-1447).
 *
 * What is held here is the one thing the old `<a href download>` could not do:
 * come back. Both downloads were a navigation until 0.2.2, and on any answer that
 * was not 200 the browser followed the link into nothing — the screen stayed on
 * `/console/settings`, no file and no message, which is how QA measured SUP-1445.
 * So these cases are the answers, each as the screen has to read it:
 *
 *  - the **bytes**, with the name the relay composed, off its own header;
 *  - a 403 `stale-auth`, which is the step-up and not a retry;
 *  - a 403 `role`, which is the node accepting this person and refusing the act;
 *  - a 500 with the node's own sentence on it — SUP-1445 itself — kept whole,
 *    because the node's line and the code are the whole message under a download;
 *  - a relay that did not answer at all, which is **this container** and carries
 *    no code and no sentence of the node's for the screen to attribute to it.
 *
 * The answers are read by the same function every *write* on this surface is read
 * by, which is the reason this suite asserts on `kind` rather than on a status:
 * a second reading of a 403 would be the one that drifted.
 */
describe('exportArchive', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const answering = (response: Response) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response);
    vi.stubGlobal('fetch', fetcher);
    return fetcher;
  };

  it('returns the bytes under the name the relay put in content-disposition', async () => {
    const fetcher = answering(
      new Response('{"generation":3}', {
        status: 200,
        headers: {
          'content-type': 'application/json; charset=utf-8',
          'content-disposition': 'attachment; filename="cohort-agent-archive-2027-01-01-with-private-store.json"',
        },
      }),
    );

    const answer = await exportArchive(true);

    expect(fetcher).toHaveBeenCalledWith('/api/console/export?includePrivate=true', { cache: 'no-store' });
    expect(answer.kind).toBe('ok');
    if (answer.kind !== 'ok') return;
    expect(answer.filename).toBe('cohort-agent-archive-2027-01-01-with-private-store.json');
    expect(await answer.blob.text()).toBe('{"generation":3}');
  });

  it('names the file itself only where the relay named none', async () => {
    const fetcher = answering(new Response('{}', { status: 200 }));

    const answer = await exportArchive(false);

    expect(fetcher).toHaveBeenCalledWith('/api/console/export', { cache: 'no-store' });
    expect(answer.kind === 'ok' && answer.filename).toBe('cohort-agent-archive.json');
  });

  it('reads a 403 stale-auth as the step-up, not as a retry', async () => {
    answering(Response.json({ status: 'forbidden', requiredRole: 'officer' }, { status: 403 }));

    const answer = await exportArchive(true);

    expect(answer).toEqual({ kind: 'stale-auth' });
    expect(downloadRefusalOf(answer as never)).toEqual({ kind: 'stale-auth' });
  });

  it('keeps a 403 role apart from it, with the role the node named', async () => {
    answering(Response.json({ status: 'forbidden', requiredRole: 'officer', reason: 'role' }, { status: 403 }));

    const answer = await exportArchive(false);

    expect(answer).toEqual({ kind: 'role', requiredRole: 'officer' });
    expect(downloadRefusalOf(answer as never)).toEqual({ kind: 'forbidden', requiredRole: 'officer' });
  });

  it('carries the node’s own sentence and the code on a 500 — SUP-1445', async () => {
    answering(Response.json({ status: 'unavailable', reason: 'Internal server error' }, { status: 500 }));

    const answer = await exportArchive(true);

    expect(answer).toEqual({ kind: 'unavailable', http: 500, reason: 'Internal server error' });
    expect(downloadRefusalOf(answer as never)).toEqual({
      kind: 'unserved',
      http: 500,
      reason: 'Internal server error',
    });
  });

  it('says nothing of the node’s where the relay itself did not answer', async () => {
    const fetcher = vi.fn<typeof fetch>().mockRejectedValue(new TypeError('Failed to fetch'));
    vi.stubGlobal('fetch', fetcher);

    const answer = await exportArchive(false);

    /* No `http` and no `reason`: the screen draws its own account of the silence
       rather than attributing one to a node that was never reached. */
    expect(answer).toEqual({ kind: 'unavailable' });
    expect(downloadRefusalOf(answer as never)).toEqual({ kind: 'unserved' });
  });
});

/**
 * Three states and not the six an apply has.
 *
 * A 409, a 422 and a session's own state are answers the node does not give a
 * `GET` of this route, and a branch for a state that cannot happen is a branch
 * nobody sees fail. They fall to `unserved`, whose sentence is true of them, and
 * the node's own line still travels — so an answer this build did not model is
 * readable rather than silent, which is the whole point of the issue.
 */
describe('downloadRefusalOf', () => {
  it('folds a conflict the export route cannot answer into unserved', () => {
    expect(downloadRefusalOf({ kind: 'stale', currentGeneration: 4 })).toEqual({ kind: 'unserved' });
  });

  it('keeps the node’s sentence when it folds an unmodelled answer', () => {
    expect(downloadRefusalOf({ kind: 'uncheckable', reason: 'officer is not a field of a download' })).toEqual({
      kind: 'unserved',
      reason: 'officer is not a field of a download',
    });
  });
});
