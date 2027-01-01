import { afterEach, describe, expect, it, vi } from 'vitest';

import { IMPORT_TIMEOUT_MS } from '@/server/console-archive';
import { WRITE_TIMEOUT_MS } from '@/server/console-write';

import {
  IMPORT_POST_TIMEOUT_MS,
  importArchive,
  POST_TIMEOUT_MS,
  post,
  refusalOf,
  type Written,
} from './console-client';

/**
 * Which answer a console write came back as (ADR-010 appendix, SUP-1446).
 *
 * The node's own refusals have been covered end to end since SUP-1405 — a 409
 * carries a generation, a 422 carries a field, a 403 carries a role and a reason
 * — and every one of them is JSON this surface writes. What was not covered is
 * the answer that is **not** the node's: an ingress refusing a body for its size
 * in front of the node, a gateway answering with a page of its own, a request
 * that never answers at all. All three used to land on one kind whose panel says
 * the write may have landed and offers the re-read, which on a 413 is false twice
 * over — nothing was parsed and the generation never moved.
 *
 * It is a unit suite and not an end-to-end one because what is under test is the
 * mapping: the only thing a real ingress would add is the HTML, which is the one
 * input that matters and is a string.
 */
describe('what a console write came back as', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /** nginx's own 413, body and all, as `client_max_body_size` produces it. */
  const NGINX_413 =
    '<html>\r\n<head><title>413 Request Entity Too Large</title></head>\r\n<body>\r\n' +
    '<center><h1>413 Request Entity Too Large</h1></center>\r\n<hr><center>nginx</center>\r\n</body>\r\n</html>\r\n';

  const answering = (body: string, init: ResponseInit & { headers?: Record<string, string> }): void => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(body, init)),
    );
  };

  it('reads an ingress 413 as a refusal for size and not as a lost answer', async () => {
    answering(NGINX_413, { status: 413, headers: { 'content-type': 'text/html' } });

    const answer = await post('/api/console/import', { archive: {} });

    expect(answer).toEqual<Written>({ kind: 'too-large' });
    /* The panel that says nothing was applied, rather than the one that says an
       answer may have been lost over a write that may have landed. */
    expect(refusalOf(answer as Exclude<Written, { kind: 'ok' }>)).toEqual({ kind: 'too-large' });
  });

  it('reads the node’s own 413 the same way, with the sentence the relay kept', async () => {
    /* The node's body parser refuses an archive over `JSON_BODY_LIMIT` with
       Nest's own shape, which `console-write.ts` relays as `too-large` with the
       message as the reason. */
    answering(JSON.stringify({ status: 'too-large', reason: 'request entity too large' }), {
      status: 413,
      headers: { 'content-type': 'application/json' },
    });

    expect(await post('/api/console/import', { archive: {} })).toEqual<Written>({
      kind: 'too-large',
      reason: 'request entity too large',
    });
  });

  it('names the hop that answered where the refusal carried no JSON at all', async () => {
    answering('<html><head><title>502 Bad Gateway</title></head></html>', {
      status: 502,
      headers: { 'content-type': 'text/html' },
    });

    const answer = await post('/api/console/settings/apply', {});

    expect(answer).toEqual<Written>({ kind: 'unavailable', http: 502 });
    /* Still `failed` — over a 502 the apply may have landed and the re-read is
       what says which — and carrying the code, so the sentence is about the hop
       and not about a node that was never asked. */
    expect(refusalOf(answer as Exclude<Written, { kind: 'ok' }>)).toEqual({ kind: 'failed', http: 502 });
  });

  it('answers a request that never answers, rather than leaving the screen sending', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async (_path: string, init?: RequestInit) =>
          await new Promise<Response>((_resolve, reject) => {
            /* What `AbortSignal.timeout` does to a fetch that hangs, which is the
               only failure this screen could not draw: no receipt, no refusal,
               and nothing to press. */
            init?.signal?.addEventListener('abort', () => reject(new DOMException('timed out', 'TimeoutError')));
          }),
      ),
    );

    const answer = await post('/api/console/import', {}, 10);

    expect(answer).toEqual<Written>({ kind: 'unavailable' });
    expect(refusalOf(answer as Exclude<Written, { kind: 'ok' }>)).toEqual({ kind: 'failed' });
  });

  it('leaves the node’s own refusals exactly where they were', async () => {
    answering(JSON.stringify({ status: 'stale-generation', currentGeneration: 7 }), {
      status: 409,
      headers: { 'content-type': 'application/json' },
    });
    expect(await post('/api/console/settings/apply', {})).toEqual<Written>({ kind: 'stale', currentGeneration: 7 });

    answering(JSON.stringify({ status: 'uncheckable', field: 'officer', reason: 'another officer signed it' }), {
      status: 422,
      headers: { 'content-type': 'application/json' },
    });
    expect(await post('/api/console/import', {})).toEqual<Written>({
      kind: 'uncheckable',
      field: 'officer',
      reason: 'another officer signed it',
    });

    answering(JSON.stringify({ reason: 'role', requiredRole: 'officer' }), {
      status: 403,
      headers: { 'content-type': 'application/json' },
    });
    expect(await post('/api/console/import', {})).toEqual<Written>({ kind: 'role', requiredRole: 'officer' });

    answering(JSON.stringify({ reason: 'stale-auth' }), {
      status: 403,
      headers: { 'content-type': 'application/json' },
    });
    expect(await post('/api/console/import', {})).toEqual<Written>({ kind: 'stale-auth' });
  });

  it('still reads the door as the door when the body behind it is a page', async () => {
    /* A 401 or a 403 is the same fact whatever document came with it — this
       person's session is gone and the remedy is the same sign-in — so the status
       code keeps deciding those, and only the answer nothing else claimed gains
       the code of the hop that sent it. */
    answering('<html><head><title>401 Authorization Required</title></head></html>', {
      status: 401,
      headers: { 'content-type': 'text/html' },
    });
    expect(await post('/api/console/import', {})).toEqual<Written>({ kind: 'stale-auth' });

    answering('<html><head><title>409</title></head></html>', {
      status: 409,
      headers: { 'content-type': 'text/html' },
    });
    expect(await post('/api/console/settings/apply', {})).toEqual<Written>({ kind: 'stale' });
  });

  it('gives every write a ceiling, and never one below the relay’s own', () => {
    /* A browser that gave up first would discard an answer the server was still
       going to send — and the import's is four applies' worth of verification,
       so the two ceilings are not one number. */
    expect(POST_TIMEOUT_MS).toBeGreaterThan(WRITE_TIMEOUT_MS);
    expect(IMPORT_POST_TIMEOUT_MS).toBeGreaterThan(IMPORT_TIMEOUT_MS);
  });

  it('attaches the ceiling to the request itself', async () => {
    const signalled: boolean[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_path: string, init?: RequestInit) => {
        /* A timeout cannot be read back off an `AbortSignal`, so what is asserted
           is that one is attached at all: a write with no signal is the screen
           that sits on *the node is verifying* for ever. */
        signalled.push(init?.signal instanceof AbortSignal);
        return Response.json({ generation: 1 });
      }),
    );

    await post('/api/console/settings/apply', {});
    await importArchive({});

    expect(signalled).toEqual([true, true]);
  });
});
