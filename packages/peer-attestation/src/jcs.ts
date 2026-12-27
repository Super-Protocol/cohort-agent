/**
 * JSON Canonicalization Scheme (RFC 8785).
 *
 * Every hash this package binds a signature to — the identity document, the handshake proof,
 * the exchange request — is taken over the canonical form, so two implementations that agree
 * on the data agree on the bytes. `JSON.stringify` alone does not: it preserves insertion
 * order of object keys.
 *
 * Numbers are serialised with ECMAScript's `Number::toString`, which is exactly what RFC 8785
 * section 3.2.2.3 prescribes, so `JSON.stringify` is correct for them; non-finite numbers have
 * no JSON form and are rejected rather than silently turned into `null`.
 */
export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue | undefined };

export class CanonicalisationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CanonicalisationError';
  }
}

export function jcs(value: JsonValue): string {
  return serialise(value, '$');
}

function serialise(value: JsonValue | undefined, path: string): string {
  if (value === null) return 'null';

  switch (typeof value) {
    case 'boolean':
      return value ? 'true' : 'false';
    case 'number':
      if (!Number.isFinite(value)) {
        throw new CanonicalisationError(`${path} is ${String(value)}, which has no JSON representation`);
      }
      // JSON.stringify(-0) is "0", which is what RFC 8785 requires.
      return JSON.stringify(value);
    case 'string':
      return JSON.stringify(value);
    case 'undefined':
      throw new CanonicalisationError(`${path} is undefined; drop the key instead of canonicalising it`);
    default:
      break;
  }

  if (Array.isArray(value)) {
    return `[${value.map((item, index) => serialise(item, `${path}[${index}]`)).join(',')}]`;
  }

  if (typeof value === 'object') {
    const entries = Object.entries(value).filter(([, item]) => item !== undefined) as [string, JsonValue][];
    // RFC 8785 sorts by the UTF-16 code units of the key, which is what `<` compares in JS.
    entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    const body = entries.map(([key, item]) => `${JSON.stringify(key)}:${serialise(item, `${path}.${key}`)}`).join(',');
    return `{${body}}`;
  }

  throw new CanonicalisationError(`${path} is a ${typeof value}, which has no JSON representation`);
}

/** The canonical bytes a signature is taken over. */
export function jcsBytes(value: JsonValue): Uint8Array {
  return new TextEncoder().encode(jcs(value));
}
