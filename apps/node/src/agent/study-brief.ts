import { readFileSync } from 'node:fs';

import { purposeSchema, sessionCriterionSchema, tokenSchema } from '@cohort-agent/schemas';
import { z } from 'zod';

/**
 * Pharma's study brief: the typed statement of what it wants to know.
 *
 * Typed on purpose and all the way down. The criteria that cross the boundary are
 * drawn from a closed vocabulary (architecture 5.1), so there is no prose on
 * Pharma's side to interpret and nothing for a model to read: `CohortCriteria` is
 * a *rewriting* of this file, not an inference from it. The reasoning in this
 * application is where the input is genuinely unstructured — the Clinic's notes —
 * and putting a model in front of a document that is already typed would make the
 * recording non-deterministic for nothing (docs/local-agent.md).
 */
export const studyBriefSchema = z
  .object({
    'SYNTHETIC DATA': z.string().optional(),
    studyId: tokenSchema,
    /**
     * The purpose, from the closed set the Cedar context declares (`exchangeProposalSchema`).
     *
     * Narrower than a token on purpose: the proposal this brief becomes carries it as an enum, so
     * a brief naming a purpose no boundary can evaluate is refused here rather than at the
     * handshake.
     */
    purpose: purposeSchema,
    /** The dataset the question is about; the peer's, not this node's. */
    datasetId: tokenSchema,
    /**
     * The organizations this brief is put to, by the name the pack knows them under.
     *
     * The sponsor's own statement of whom it is asking, and as typed as the rest of the brief. It
     * has to be stated: a pack says where a peer is and which digests are approved for it, and
     * nothing in it says which peer holds the dataset the brief names — so a driver without this
     * would either fan the question out to every peer or guess.
     */
    peerOrganizations: z.array(tokenSchema).min(1),
    /**
     * The criteria, declared where the console's session parameters declare them
     * (ADR-010 §5.1).
     *
     * One schema and not two: an operator starting a session edits these criteria
     * and the node runs the act with the edited set, so "what a criterion is" has
     * to be one answer — a second declaration here would be a brief the console
     * could not round-trip.
     */
    criteria: z.array(sessionCriterionSchema).min(1),
    attributeClasses: z.array(tokenSchema).min(1),
    outputKind: z.enum(['aggregate', 'range', 'psi-cardinality']),
    minSampleSize: z.int().min(0),
    roundingWidth: z.int().min(1),
  })
  .strict();

export type StudyBrief = z.infer<typeof studyBriefSchema>;

export class StudyBriefError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StudyBriefError';
  }
}

export function loadStudyBrief(path: string): StudyBrief {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'));
  } catch (cause) {
    throw new StudyBriefError(`${path} cannot be read: ${(cause as Error).message}`);
  }
  return parseStudyBrief(raw, path);
}

/** The same check, over a brief that came from the signed pack rather than from a file. */
export function parseStudyBrief(raw: unknown, source: string): StudyBrief {
  const parsed = studyBriefSchema.safeParse(raw);
  if (!parsed.success) {
    throw new StudyBriefError(
      `${source} is not a study brief: ${parsed.error.issues
        .map((issue) => `${issue.path.join('.') || '<root>'}: ${issue.message}`)
        .join('; ')}`,
    );
  }
  return parsed.data;
}
