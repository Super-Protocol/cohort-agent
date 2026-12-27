import { type JsonValue, sha256OfJson } from '@cohort-agent/peer-attestation';
import type { ExchangeContext, PassportClaims, PassportScope } from '@cohort-agent/schemas';

/**
 * The narrowing rule (ADR-005 item 3), as a table.
 *
 * It is monotone by construction: every field moves in one direction only, so a chain of any
 * length can be checked link by link and the conclusion holds for the whole of it. A violation
 * is an issuer bug on the delegating side and a refusal on the receiving side; both say which
 * rule was broken, because "the scope widened" is not a diagnosis.
 */
export type NarrowingRule =
  | 'attribute-classes-subset'
  | 'output-kinds-subset'
  | 'k-floor-rises'
  | 'k-ceiling-falls'
  | 'rounding-width-rises'
  | 'not-after-earlier';

export interface NarrowingViolation {
  rule: NarrowingRule;
  detail: string;
}

/** `sha256/<base64url>` over the canonical form of a scope — what receipts record. */
export function scopeHash(scope: PassportScope): Promise<string> {
  return sha256OfJson(normaliseScope(scope) as unknown as JsonValue);
}

/**
 * The scope as it is signed and hashed: members sorted and de-duplicated.
 *
 * JCS (RFC 8785) sorts object keys and leaves array order alone, so two issuers that agree on
 * the members of a set would otherwise disagree on its hash. Sets are sets here, and the
 * canonical form says so.
 */
export function normaliseScope(scope: PassportScope): PassportScope {
  return {
    ...scope,
    attributeClasses: sortedUnique(scope.attributeClasses),
    outputKinds: sortedUnique(scope.outputKinds),
  };
}

/**
 * Every way a child scope fails to be a narrowing of its parent. Empty means it narrows.
 *
 * Equality is a narrowing: a delegation that passes its scope on unchanged hands over no more
 * than it holds, which is the property this rule exists to keep.
 */
export function narrowingViolations(parent: PassportScope, child: PassportScope): NarrowingViolation[] {
  const violations: NarrowingViolation[] = [];

  const addedClasses = child.attributeClasses.filter((member) => !parent.attributeClasses.includes(member));
  if (addedClasses.length > 0) {
    violations.push({
      rule: 'attribute-classes-subset',
      detail: `attribute classes ${addedClasses.join(', ')} are not in the parent scope`,
    });
  }

  const addedKinds = child.outputKinds.filter((member) => !parent.outputKinds.includes(member));
  if (addedKinds.length > 0) {
    violations.push({
      rule: 'output-kinds-subset',
      detail: `output kinds ${addedKinds.join(', ')} are not in the parent scope`,
    });
  }

  if (child.kMin < parent.kMin) {
    violations.push({ rule: 'k-floor-rises', detail: `kMin fell from ${parent.kMin} to ${child.kMin}` });
  }
  if (child.kMax > parent.kMax) {
    violations.push({ rule: 'k-ceiling-falls', detail: `kMax rose from ${parent.kMax} to ${child.kMax}` });
  }
  if (child.roundingWidthMin < parent.roundingWidthMin) {
    violations.push({
      rule: 'rounding-width-rises',
      detail: `roundingWidthMin fell from ${parent.roundingWidthMin} to ${child.roundingWidthMin}`,
    });
  }
  if (Date.parse(child.notAfter) > Date.parse(parent.notAfter)) {
    violations.push({
      rule: 'not-after-earlier',
      detail: `notAfter moved out from ${parent.notAfter} to ${child.notAfter}`,
    });
  }

  return violations;
}

/** A scope whose floor is above its ceiling permits nothing and is never issued. */
export function isEmptyScope(scope: PassportScope): boolean {
  return scope.kMin > scope.kMax;
}

/**
 * Why an exchange request is outside the scope of the passport presented with it.
 *
 * This is the join between the two halves of the design: the Cedar context carries
 * `passportKMin`, `passportKMax` and `passportDepth`, and the two passport `forbid`s decide on
 * them (architecture 4.2). Without this check those three numbers would be a claim the
 * requester made about itself, and `within-passport-ceiling` would forbid nothing a caller did
 * not want forbidden.
 */
export function requestViolations(leaf: PassportClaims, context: ExchangeContext): string[] {
  const reasons: string[] = [];
  const scope = leaf.scope;

  if (context.passportKMin !== scope.kMin) {
    reasons.push(`context.passportKMin is ${context.passportKMin} where the passport grants ${scope.kMin}`);
  }
  if (context.passportKMax !== scope.kMax) {
    reasons.push(`context.passportKMax is ${context.passportKMax} where the passport grants ${scope.kMax}`);
  }
  if (context.passportDepth !== leaf.task.depth) {
    reasons.push(`context.passportDepth is ${context.passportDepth} where the passport is at depth ${leaf.task.depth}`);
  }
  if (context.purpose !== leaf.task.purpose) {
    reasons.push(`the request's purpose is ${context.purpose} where the passport was issued for ${leaf.task.purpose}`);
  }

  const outside = context.attributeClasses.filter((member) => !scope.attributeClasses.includes(member));
  if (outside.length > 0) {
    reasons.push(`the request asks about ${outside.join(', ')}, which the passport does not carry`);
  }
  if (!scope.outputKinds.includes(context.outputKind)) {
    reasons.push(`the request asks for a ${context.outputKind}, which the passport does not carry`);
  }
  if (context.roundingWidth < scope.roundingWidthMin) {
    reasons.push(
      `the request rounds to ${context.roundingWidth} where the passport requires at least ${scope.roundingWidthMin}`,
    );
  }

  return reasons;
}

function sortedUnique<T extends string>(values: readonly T[]): T[] {
  return [...new Set(values)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}
