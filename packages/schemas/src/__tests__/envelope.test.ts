import { describe, expect, it } from 'vitest';
import { inspectEnvelope, replaceSingleDataPart } from '../index.js';
import { cohortResult, dataEnvelope, protobufEnvelope } from './fixtures.js';

describe('A2A envelope discipline', () => {
  it('accepts a single data part in the JSON-RPC encoding', () => {
    const inspection = inspectEnvelope(dataEnvelope(cohortResult()));
    expect(inspection.ok).toBe(true);
    expect(inspection.dataParts).toEqual([cohortResult()]);
  });

  it('accepts a single data part in the protobuf-derived encoding', () => {
    const inspection = inspectEnvelope(protobufEnvelope(cohortResult()));
    expect(inspection.ok).toBe(true);
    expect(inspection.dataParts).toEqual([cohortResult()]);
  });

  it('rejects a TextPart', () => {
    const inspection = inspectEnvelope({
      parts: [
        { kind: 'data', data: cohortResult() },
        { kind: 'text', text: 'and a note' },
      ],
    });
    expect(inspection.ok).toBe(false);
    expect(inspection.offendingParts).toEqual(['text']);
    expect(inspection.dataParts).toEqual([]);
  });

  it('rejects a FilePart in either encoding', () => {
    expect(inspectEnvelope({ parts: [{ kind: 'file', file: { uri: 'x' } }] }).offendingParts).toEqual(['file']);
    expect(inspectEnvelope({ parts: [{ content: { $case: 'url', value: 'https://x' } }] }).offendingParts).toEqual([
      'file',
    ]);
  });

  it('rejects a part with no recognisable encoding', () => {
    expect(inspectEnvelope({ parts: [{ payload: 'x' }] }).offendingParts).toEqual(['unrecognised']);
  });

  it('rejects a data part whose data is not an object', () => {
    expect(inspectEnvelope({ parts: [{ kind: 'data', data: 'a string' }] }).ok).toBe(false);
  });

  it('rejects an envelope with no parts at all', () => {
    expect(inspectEnvelope({ parts: [] }).ok).toBe(false);
    expect(inspectEnvelope({}).ok).toBe(false);
    expect(inspectEnvelope(null).ok).toBe(false);
  });

  it('rebuilds an envelope around a replaced payload', () => {
    const rebuilt = replaceSingleDataPart(dataEnvelope(cohortResult()), { messageType: 'X' });
    expect(inspectEnvelope(rebuilt).dataParts).toEqual([{ messageType: 'X' }]);
  });

  it('refuses to rebuild an envelope that is not a single data part', () => {
    expect(() => replaceSingleDataPart({ parts: [] }, {})).toThrow();
  });
});
