/**
 * The closed vocabulary a node's policy set declares. Enum fields on the boundary may only carry
 * members of these sets (architecture 5.1: "Every enum is drawn from the vocabulary in the policy
 * set"); `packages/boundary` loads it from the signed policy set and hands it to the gateway.
 */
export interface PolicyVocabulary {
  purposes: readonly string[];
  attributeClasses: readonly string[];
  criterionIds: readonly string[];
  /** Admissible enum values of a criterion, across all criteria. */
  criterionValues: readonly string[];
}

export interface VocabularySets {
  purposes: ReadonlySet<string>;
  attributeClasses: ReadonlySet<string>;
  criterionIds: ReadonlySet<string>;
  criterionValues: ReadonlySet<string>;
}

export function toSets(vocabulary: PolicyVocabulary): VocabularySets {
  return {
    purposes: new Set(vocabulary.purposes),
    attributeClasses: new Set(vocabulary.attributeClasses),
    criterionIds: new Set(vocabulary.criterionIds),
    criterionValues: new Set(vocabulary.criterionValues),
  };
}
