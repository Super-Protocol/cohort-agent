import { describe, expect, it } from 'vitest';
import { CanonicalisationError, jcs } from '../jcs.js';

describe('jcs', () => {
  it('sorts object keys by UTF-16 code unit, not by insertion order', () => {
    expect(jcs({ b: 1, a: 2, A: 3 })).toBe('{"A":3,"a":2,"b":1}');
  });

  it('is stable whichever order the same object is built in', () => {
    const one = { nonce: 'n', calleeHost: 'a', callerHost: 'b', exchangeHash: 'h' };
    const other = { exchangeHash: 'h', callerHost: 'b', calleeHost: 'a', nonce: 'n' };
    expect(jcs(one)).toBe(jcs(other));
  });

  it('keeps array order', () => {
    expect(jcs([3, 1, 2])).toBe('[3,1,2]');
  });

  it('serialises numbers the way RFC 8785 prescribes', () => {
    expect(jcs({ zero: 0, negativeZero: -0, big: 1e21, frac: 0.1 })).toBe(
      '{"big":1e+21,"frac":0.1,"negativeZero":0,"zero":0}',
    );
  });

  it('escapes strings as JSON does', () => {
    expect(jcs({ s: 'a"b\\c\ndé' })).toBe('{"s":"a\\"b\\\\c\\ndé"}');
  });

  it('drops keys whose value is undefined rather than writing null', () => {
    expect(jcs({ a: 1, b: undefined })).toBe('{"a":1}');
  });

  it('refuses a number with no JSON form instead of turning it into null', () => {
    expect(() => jcs({ a: Number.NaN })).toThrow(CanonicalisationError);
    expect(() => jcs({ a: Number.POSITIVE_INFINITY })).toThrow(CanonicalisationError);
  });

  it('refuses undefined in an array, where dropping it would shift the rest', () => {
    expect(() => jcs([1, undefined as never, 2])).toThrow(CanonicalisationError);
  });

  it('nests', () => {
    expect(jcs({ outer: { b: [1, { d: null, c: true }], a: 'x' } })).toBe(
      '{"outer":{"a":"x","b":[1,{"c":true,"d":null}]}}',
    );
  });
});
