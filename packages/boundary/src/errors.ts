/**
 * Stages at which the boundary can refuse to produce a decision.
 *
 * Every one of them is an **ERROR** outcome, never DECLINED (ADR-003 item 4).
 * A configuration bug must not reach a screen as a privacy decision, so the
 * engine answers "I could not decide" loudly instead of answering "denied"
 * quietly.
 */
export type BoundaryErrorStage =
  | 'policy-set'
  | 'policy-signature'
  | 'entities'
  | 'request-schema'
  | 'request-mapping'
  | 'principal-missing'
  | 'resource-missing'
  | 'engine';

export class BoundaryError extends Error {
  readonly stage: BoundaryErrorStage;
  readonly details: string[];

  constructor(stage: BoundaryErrorStage, message: string, details: string[] = []) {
    super(details.length > 0 ? `${message}\n${details.map((d) => `  - ${d}`).join('\n')}` : message);
    this.name = 'BoundaryError';
    this.stage = stage;
    this.details = details;
  }
}
