import { exchangeHash } from '@cohort-agent/boundary';
import type { ExchangeRequest } from '@cohort-agent/schemas';
import { describe, expect, it } from 'vitest';

import { runPsiRequestOf } from './psi-run.gate.js';

const ADMITTED: ExchangeRequest = {
  subject: {
    type: 'agent',
    id: 'spiffe://clinic.conf-apps.superprotocol.dev/cohort-agent/node/45ef61b52212',
    properties: { instance: 'i-01' },
  },
  action: { name: 'exchange' },
  resource: { type: 'dataset', id: 'clinic-records' },
  context: {
    outputKind: 'range',
    minSampleSize: 10,
    roundingWidth: 20,
    attributeClasses: ['biomarker.x.presence'],
    rawRecords: false,
    freeText: false,
    purpose: 'cohort-feasibility',
    passportDepth: 1,
    passportKMin: 10,
    passportKMax: 20,
  },
};

describe('the document a PSI run is decided over', () => {
  it('moves the action and the output kind, and nothing else', () => {
    const request = runPsiRequestOf(ADMITTED);

    expect(request.action).toEqual({ name: 'run-psi' });
    expect(request.context.outputKind).toBe('psi-cardinality');
    // Everything a boundary decides on is the handshake's: the scope the exchange was admitted
    // under is the scope the run is decided under, and not one chosen after the fact (ADR-003
    // item 5).
    expect({ ...request, action: null, context: { ...request.context, outputKind: null } }).toEqual({
      ...ADMITTED,
      action: null,
      context: { ...ADMITTED.context, outputKind: null },
    });
  });

  it('leaves the admitted request untouched, so the exchange keeps its own hash', async () => {
    const before = await exchangeHash(ADMITTED);
    const request = runPsiRequestOf(ADMITTED);

    expect(await exchangeHash(ADMITTED)).toBe(before);
    // A different document, therefore a different hash: the run's evaluation is its own and is
    // found by its `cedar.action`, never by standing in for the handshake's.
    expect(await exchangeHash(request)).not.toBe(before);
  });

  it('refuses a request the published schema does not describe', () => {
    expect(() => runPsiRequestOf({ ...ADMITTED, resource: { type: 'dataset', id: 'Not A Token' } })).toThrow(
      /published schema/,
    );
  });
});
