import { describe, expect, it } from 'vitest';

import { operator } from './operator';
import { product } from './product';

/**
 * The sentences this product may not speak, held by a test (SUP-1389).
 *
 * ADR-008 has a "sentences that may not be spoken" list and ADR-010 §2.6 and §6
 * add to it. Every entry is a claim the architecture does not support, and until
 * this release the list was enforced by whoever happened to read the diff.
 *
 * That was tolerable while the product only *reported*: a screen that shows what
 * a node did can overstate it, but the facts underneath are the receipts. The
 * operator console says who authorized what, and the one way to turn this
 * application into a lie is to let a screen say that a human signed something the
 * node signed on their request. A reviewer catches that once. A test catches it
 * every time somebody writes a new sentence at eleven at night.
 *
 * It walks the **values**, not the files: the prose in this directory explains
 * each banned phrase and therefore contains it, which is exactly where it should
 * be.
 */
const BANNED: { pattern: RegExp; why: string }[] = [
  {
    /**
     * Narrow on purpose, and the narrowness is the point.
     *
     * The officer's own key *does* sign two things, out of band: the organization
     * pack and the policy set inside it, which is generation 0 (ADR-010 §3.4).
     * Saying so is not the banned claim — it is the anchor the whole chain hangs
     * from, and a console that could not say it would have nothing to explain
     * generation 0 with. What may never be said is that an officer signed a set
     * **this console applied**, because the node signed that one, in the
     * perimeter, on their authorized request.
     *
     * So `the set the officer signed` passes and `signed by the officer` does
     * not: the first names a document, the second names an act of signing on
     * this surface.
     */
    pattern: /signed by (the )?officer|officer[’']s signature|officer signed (the boundary|this)/i,
    why: 'ADR-010 §2.6: the node signs, inside the perimeter, on an officer’s authorized request',
  },
  {
    pattern: /hardware[- ]verified|attested officer|cryptographically proven officer/i,
    why: 'ADR-010 §2.4: the identity provider attests the person; hardware attests the deployment',
  },
  {
    pattern: /console is attested|attested console/i,
    why: 'ADR-010 §6: the deployment is attested; the console is a screen on it',
  },
  {
    /**
     * The imperative form of the same claim, and the one a reader meets last.
     *
     * `Apply and sign` / `Revoke and sign` tell the officer that pressing the
     * button is them signing. It is not: the node signs, inside the perimeter,
     * on their authorized request. The button says what they do and the line
     * under it says who signs (`SigningNote`).
     */
    pattern: /\b(apply|revoke|rotate|stop|import|approve) and sign\b/i,
    why: 'ADR-010 §2.6: the officer applies; the node signs, on their authorized request',
  },
  {
    pattern: /about to sign/i,
    why: 'ADR-010 §2.6: a person is about to apply something; the node is what signs it',
  },
  {
    pattern: /\bimmediately\b/i,
    why: 'ADR-010 §4.1: a changed set reaches a peer at its next handshake, and no earlier',
  },
  {
    pattern: /zero bytes(?! of data)/i,
    why: 'ADR-008: "zero bytes" is only ever said with "of data"',
  },
  {
    pattern: /hardware[- ]attested model|model is attested like/i,
    why: 'ADR-008: the model endpoint is verified because the node called it, which is a different claim',
  },
  {
    pattern: /\bSPIRE\b|implements WIMSE/i,
    why: 'ADR-008: neither is what this product does',
  },
  {
    pattern: /not even their sizes/i,
    why: 'ADR-008: a PSI run reveals a cardinality, so the sizes are not secret',
  },
  {
    pattern: /independently verified(?!.*collateral)/i,
    why: 'ADR-008: only ever with "with the collateral cached at pin time"',
  },
];

/** Every string value in a copy tree, with the path it sits at. */
function strings(value: unknown, path = ''): { path: string; text: string }[] {
  if (typeof value === 'string') return [{ path, text: value }];
  if (value === null || typeof value !== 'object') return [];
  return Object.entries(value as Record<string, unknown>).flatMap(([key, child]) =>
    strings(child, path === '' ? key : `${path}.${key}`),
  );
}

describe.each([
  ['operator', operator],
  ['product', product],
])('%s copy says nothing the architecture does not support', (name, tree) => {
  const all = strings(tree, name);

  it('has something to check', () => {
    // A rename that emptied this list would make every assertion below pass.
    expect(all.length).toBeGreaterThan(40);
  });

  it.each(BANNED)('never says $pattern — $why', ({ pattern }) => {
    const offenders = all.filter((entry) => pattern.test(entry.text)).map((entry) => `${entry.path}: ${entry.text}`);
    expect(offenders).toEqual([]);
  });
});

/**
 * The three sentences ADR-010 §2.6 fixes are the ones that have to be *there*.
 *
 * A banned-phrase list stops the screen saying the wrong thing; it does not make
 * it say the right one. These three are the wording the record chose, so a
 * paraphrase that drifted back towards "the officer signed it" would pass every
 * assertion above.
 */
describe('the wording ADR-010 §2.6 fixes', () => {
  it('says who applied it and who signed it, in that order', () => {
    expect(operator.boundary.appliedBy).toBe('Applied by {who} · signed by the node');
  });

  it('names the issuer as what authorized it', () => {
    expect(operator.boundary.authorizedThrough).toBe('Authorized through {issuer}');
  });

  it('names the change by its receipt', () => {
    expect(operator.boundary.done.receipt).toContain('receipt {span}');
  });

  it('says a peer compares the hash at its next handshake', () => {
    expect(operator.boundary.review.peersNote).toContain('next handshake');
  });

  /**
   * The buttons, and the line that carries the half they cannot.
   *
   * A banned-phrase list stops `Apply and sign` coming back; it does not make
   * the screen say who signs. These two assertions are the positive half.
   */
  it('gives the apply its own note about who signs', () => {
    expect(operator.boundary.review.apply).toBe('Apply');
    expect(operator.boundary.review.applyNote).toBe('Your node signs and records it.');
  });

  it('gives every two-step confirmation the same note', () => {
    for (const note of [
      operator.peers.revokeConfirmNote,
      operator.sessions.stopConfirmNote,
      operator.organization.rotateConfirmNote,
    ]) {
      expect(note).toMatch(/^Your node signs/);
    }
  });
});

/**
 * The standards table's own promise, which is about **this** release (SUP-1387).
 *
 * The lede is the sentence that says the table makes no claims, so it is the one
 * sentence on the page that may not. It used to read *"Each links to where that
 * standard does its work"* — true of the approved frame, where the fixture linked
 * all eight rows, and false of the page that ships, where four rows draw a dash
 * because this console has no screen for them yet (Design Engineer, 2026-12-31;
 * wording decided by the CTO).
 *
 * Pinned verbatim rather than by a pattern: it is a decided sentence, and the
 * next person to shorten it would reach for exactly the claim it replaced.
 */
describe('the standards table does not promise a link it does not draw', () => {
  it('keeps the sentence the CTO decided, verbatim', () => {
    expect(operator.overview.standardsLede).toBe(
      'Every row is a fact this node serves about itself, not a claim of this screen. ' +
        'Where this release already has the screen a standard acts on, the row links to it.',
    );
  });

  it('says nothing about every row linking somewhere', () => {
    expect(operator.overview.standardsLede).not.toMatch(/each links|every row links|all of them link/i);
  });
});
