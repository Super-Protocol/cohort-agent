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
  /**
   * The console's compiler refused to write a boundary (ADR-010 §2.2).
   *
   * A stage of its own because it is the one refusal that is not about a document
   * somebody handed this node: it is this node declining to write a set from a
   * sentence that does not describe one — an empty class list, a floor that is
   * not a whole number, a summary nobody wrote.
   */
  | 'boundary-compile'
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
