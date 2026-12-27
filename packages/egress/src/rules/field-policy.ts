import type { SchemaName } from '@cohort-agent/schemas';
import type { VocabularySets } from '../vocabulary.js';

/**
 * Per-schema facts the value rules need, keyed by normalised JSON pointer (`*` stands for any
 * array index).
 *
 * `opaque` lists the paths whose strings are protocol material rather than application text:
 * passport tokens are base64url JWS and PSI rounds are base64 protocol bytes, so neither can be
 * the boundary token shape. They are safe to exempt because the JSON Schema constrains both to a
 * base64 alphabet and a bounded length, and `no-records` caps their decoded size — nothing
 * human-written survives those three constraints.
 */
export interface SchemaFieldPolicy {
  opaque: readonly string[];
  /**
   * Paths the schema fixes with a `const`. Their value is part of the message type rather than
   * application data, so the token shape does not apply to them; the schema is what closes them.
   */
  fixed: readonly string[];
  enumerated: Readonly<Record<string, keyof VocabularySets>>;
}

export const FIELD_POLICY: Readonly<Record<SchemaName, SchemaFieldPolicy>> = {
  CohortCriteria: {
    fixed: ['/messageType'],
    opaque: [],
    enumerated: {
      '/purpose': 'purposes',
      '/attributeClasses/*': 'attributeClasses',
      '/criteria/*/id': 'criterionIds',
      '/criteria/*/value': 'criterionValues',
      '/criteria/*/value/*': 'criterionValues',
    },
  },
  LabRequest: {
    fixed: ['/messageType'],
    opaque: ['/passportChain/*'],
    enumerated: { '/attributeClass': 'attributeClasses' },
  },
  PsiRound: {
    fixed: ['/messageType'],
    opaque: ['/payload'],
    enumerated: {},
  },
  CohortResult: {
    fixed: ['/messageType'],
    opaque: [],
    enumerated: { '/dropoutFactor/*/criterionId': 'criterionIds' },
  },
};
