import { describe, expect, it, vi } from 'vitest';
import { messageHash } from '../hash.js';
import { createEgressGateway, type EgressConfig, type EgressRequest, evaluateEgress } from '../index.js';
import { BUDGET, criteria, draftResult, envelope, labRequest, NOW, psiRound, session, VOCABULARY } from './fixtures.js';

const config: EgressConfig = { vocabulary: VOCABULARY, now: () => NOW };

const request = (overrides: Partial<EgressRequest> = {}): EgressRequest => ({
  schema: 'CohortCriteria',
  envelope: envelope(criteria()),
  session: session(),
  ...overrides,
});

describe('the gateway lets a well-formed message through', () => {
  it('passes CohortCriteria unchanged and receipts it', () => {
    const decision = evaluateEgress(request(), config);
    expect(decision.decision).toBe('allow');
    if (decision.decision !== 'allow') return;
    expect(decision.payload).toEqual(criteria());
    expect(decision.receipt).toMatchObject({
      'message.schema': 'CohortCriteria',
      'message.hash': messageHash(criteria()),
      'egress.k': 10,
      'egress.width': 20,
      'egress.suppressed': false,
      'egress.decision': 'allow',
    });
  });

  it('passes LabRequest and PsiRound', () => {
    expect(evaluateEgress(request({ schema: 'LabRequest', envelope: envelope(labRequest()) }), config).decision).toBe(
      'allow',
    );
    expect(evaluateEgress(request({ schema: 'PsiRound', envelope: envelope(psiRound()) }), config).decision).toBe(
      'allow',
    );
  });

  it('bounds an exact count into the admitted bucket', () => {
    const decision = evaluateEgress(
      request({ schema: 'CohortResult', envelope: envelope(draftResult(47)), budget: BUDGET }),
      config,
    );
    expect(decision.decision).toBe('allow');
    if (decision.decision !== 'allow' || decision.payload.messageType !== 'CohortResult') return;
    expect(decision.payload.cohortSize).toEqual({ kind: 'range', low: 40, high: 60, width: 20 });
    expect(decision.payload.dropoutFactor[0]?.share.kind).toBe('range');
    expect(decision.receipt['egress.suppressed']).toBe(false);
    expect(decision.receipt['budget.remaining']).toBe(2);
  });

  it('suppresses a count below the admitted k and says so in the receipt', () => {
    const decision = evaluateEgress(
      request({ schema: 'CohortResult', envelope: envelope(draftResult(9)), budget: BUDGET }),
      config,
    );
    expect(decision.decision).toBe('allow');
    if (decision.decision !== 'allow' || decision.payload.messageType !== 'CohortResult') return;
    expect(decision.payload.cohortSize).toEqual({ kind: 'suppressed', k: 10 });
    expect(decision.receipt['egress.suppressed']).toBe(true);
  });

  it('hashes what will cross, not what was handed over', () => {
    const decision = evaluateEgress(
      request({ schema: 'CohortResult', envelope: envelope(draftResult(47)), budget: BUDGET }),
      config,
    );
    if (decision.decision !== 'allow') throw new Error('expected an allow');
    expect(decision.messageHash).toBe(messageHash(decision.payload));
    expect(decision.messageHash).not.toBe(messageHash(draftResult(47)));
  });
});

describe('the gateway fails closed, with the rule in the receipt', () => {
  const rejected = (overrides: Partial<EgressRequest>) => {
    const decision = evaluateEgress(request(overrides), config);
    if (decision.decision !== 'reject') throw new Error('expected a rejection');
    return decision;
  };

  it('rejects a TextPart in the envelope', () => {
    const decision = rejected({
      envelope: {
        parts: [
          { kind: 'data', data: criteria() },
          { kind: 'text', text: 'and a note' },
        ],
      },
    });
    expect(decision.rule).toBe('envelope-data-parts-only');
    expect(decision.receipt['egress.rule']).toBe('envelope-data-parts-only');
    expect(decision.receipt['egress.decision']).toBe('reject');
  });

  it('rejects a FilePart in the envelope', () => {
    expect(rejected({ envelope: { parts: [{ kind: 'file', file: { uri: 'x' } }] } }).rule).toBe(
      'envelope-data-parts-only',
    );
  });

  it('rejects more than one data part', () => {
    const decision = rejected({
      envelope: {
        parts: [
          { kind: 'data', data: criteria() },
          { kind: 'data', data: criteria() },
        ],
      },
    });
    expect(decision.reason).toContain('2 data parts');
  });

  it('rejects a payload that does not validate', () => {
    const decision = rejected({ envelope: envelope({ ...criteria(), criteria: [] }) });
    expect(decision.rule).toBe('schema-validation');
  });

  it('rejects a payload with an undeclared field', () => {
    const decision = rejected({ envelope: envelope({ ...criteria(), note: 'see attached' }) });
    expect(decision.rule).toBe('schema-validation');
  });

  it('rejects free text in a token field', () => {
    const decision = rejected({
      envelope: envelope({ ...criteria(), purpose: 'advanced-lung-cancer-patients-over-fifty' }),
    });
    expect(decision.rule).toBe('string-discipline');
    expect(decision.receipt['egress.reason']).toContain('/purpose');
  });

  it('rejects a message that references no admitted session', () => {
    const decision = rejected({
      envelope: envelope({ ...criteria(), exchangeHash: 'f'.repeat(64) }),
    });
    expect(decision.rule).toBe('request-basis');
  });

  it('rejects a hand-built count narrower than the admitted bucket', () => {
    const payload = {
      ...draftResult(47),
      cohortSize: { kind: 'range' as const, low: 46, high: 48, width: 2 },
    };
    const decision = rejected({
      schema: 'CohortResult',
      envelope: envelope(payload),
      budget: BUDGET,
    });
    expect(decision.rule).toBe('rounding');
  });

  it('rejects a suppression marker that names its own k', () => {
    const payload = { ...draftResult(47), cohortSize: { kind: 'suppressed' as const, k: 2 } };
    const decision = rejected({
      schema: 'CohortResult',
      envelope: envelope(payload),
      budget: BUDGET,
    });
    expect(decision.rule).toBe('k-threshold');
  });

  it('rejects a share narrower than the admitted bucket', () => {
    const payload = {
      ...draftResult(47),
      dropoutFactor: [
        {
          criterionId: 'age',
          share: { kind: 'range' as const, low: 0.12, high: 0.13, width: 0.01 },
        },
      ],
    };
    const decision = rejected({
      schema: 'CohortResult',
      envelope: envelope(payload),
      budget: BUDGET,
    });
    expect(decision.rule).toBe('share-ranges');
  });

  it('rejects a result once the session budget is spent', () => {
    const decision = rejected({
      schema: 'CohortResult',
      envelope: envelope(draftResult(47)),
      budget: { remainingForChain: 0, remainingForDay: 4 },
    });
    expect(decision.rule).toBe('request-basis');
    expect(decision.reason).toContain('exhausted');
  });

  it('turns an internal failure into a rejection rather than an exception', () => {
    const broken = { ...session() };
    broken.scope = { ...broken.scope, roundingWidth: 0 };
    const decision = evaluateEgress(
      {
        schema: 'CohortResult',
        envelope: envelope(draftResult(47)),
        session: broken,
        budget: BUDGET,
      },
      config,
    );
    expect(decision.decision).toBe('reject');
    if (decision.decision !== 'reject') return;
    expect(decision.rule).toBe('internal-error');
  });
});

describe('the gateway is the only way to the transport', () => {
  it('dispatches the normalised envelope when every rule allowed it', async () => {
    const seen: unknown[] = [];
    const dispatch = vi.fn(async (sealed: unknown) => {
      seen.push(sealed);
      return { ok: true };
    });
    const gateway = createEgressGateway({ dispatch, config });
    const result = await gateway.send(
      request({ schema: 'CohortResult', envelope: envelope(draftResult(47)), budget: BUDGET }),
    );
    expect(result.decision).toBe('allow');
    expect(dispatch).toHaveBeenCalledTimes(1);
    const sealed = seen[0] as { envelope: { parts: Array<{ data: unknown }> } };
    expect(sealed.envelope.parts[0]?.data).toMatchObject({
      cohortSize: { kind: 'range', low: 40, high: 60, width: 20 },
    });
  });

  it('does not reach the transport at all when a rule fires', async () => {
    const dispatch = vi.fn(async () => ({ ok: true }));
    const gateway = createEgressGateway({ dispatch, config });
    const result = await gateway.send(request({ envelope: { parts: [{ kind: 'text', text: 'hello' }] } }));
    expect(result.decision).toBe('reject');
    expect(dispatch).not.toHaveBeenCalled();
  });
});
