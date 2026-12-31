import { describe, expect, it } from 'vitest';

import { relayPath } from './relay-path.js';

/**
 * What the gate will relay to the node, and what it will not.
 *
 * The two public bundle surfaces — `/.well-known/cohort-agent/receipts/` and
 * `/.well-known/cohort-agent/ledger/` — turn a request path into a path on the
 * node's loopback surface, which is where `/internal/console/*` and
 * `/internal/exchange` also live. Percent-encoding each segment reads like a
 * defence and is not one: `encodeURIComponent('..')` is `'..'` and `new URL()`
 * normalises it, so a reader could walk out of the bundle namespace and into a
 * console document that, on a node whose pack names no identity provider, is
 * served without a token.
 *
 * So a segment is a file name or it is nothing. An allowlist, because what is
 * being defended against is every spelling of a separator and every encoding of a
 * dot — unbounded — while the names a bundle layout actually holds are not.
 */
describe('a path the gate relays', () => {
  it('passes the file names the bundle layout holds', () => {
    for (const path of [
      's-clinic/manifest.json',
      's-clinic/spans/clinic.otlp.json',
      's-clinic/signatures/lab-a.jsonl',
      's-clinic/trust/recording-cloud-2-0123456789ab.root.pem',
      's-clinic/handshake/lab-a-0123456789ab.prove.jws',
      's-clinic/entities/clinic/0123456789abcdef.json',
      's-clinic/policies/lab-a/g1/boundary.cedar',
      'provenance.json',
    ]) {
      expect(relayPath(path.split('/')), path).toBe(path);
    }
  });

  it('refuses every way of leaving the bundle namespace', () => {
    for (const path of [
      '../console/boundary',
      '..',
      'spans/../../console/boundary',
      '.',
      '',
      'spans//clinic.otlp.json',
      'spans/clinic.otlp.json\u0000',
      'spans/clinic\\clinic.otlp.json',
      'a/b/c/d/e/f/g/h/i',
    ]) {
      expect(relayPath(path.split('/')), path).toBeNull();
    }
  });

  it('refuses a segment longer than any name a bundle has', () => {
    expect(relayPath([`${'a'.repeat(200)}.json`])).toBeNull();
  });

  it('passes a token named after a jti a caller chose, dots and dashes and all', () => {
    // `tokens/<jti>.jwt` is named from the caller's own passport, and a passport is
    // archived before it is verified. A rule that refused a leading dot would let
    // one crafted passport put a key in a published manifest that this gate then
    // refuses to serve — which turns the session's verdict FAILED from the outside.
    for (const jti of ['.x.jwt', '-x.jwt', '_x.jwt', '..x.jwt']) {
      expect(relayPath(['s-clinic', 'tokens', jti]), jti).toBe(`s-clinic/tokens/${jti}`);
    }
  });
});
