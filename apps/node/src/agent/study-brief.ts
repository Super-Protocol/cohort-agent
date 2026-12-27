import { readFileSync } from 'node:fs';

import { tokenSchema } from '@cohort-agent/schemas';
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
    purpose: tokenSchema,
    criteria: z
      .array(
        z
          .object({
            id: tokenSchema,
            op: z.enum(['eq', 'in', 'gte', 'lte', 'between']),
            value: z.union([
              tokenSchema,
              z.array(tokenSchema).min(1),
              z.object({ low: z.number(), high: z.number() }).strict(),
            ]),
          })
          .strict(),
      )
      .min(1),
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
  const parsed = studyBriefSchema.safeParse(raw);
  if (!parsed.success) {
    throw new StudyBriefError(
      `${path} is not a study brief: ${parsed.error.issues
        .map((issue) => `${issue.path.join('.') || '<root>'}: ${issue.message}`)
        .join('; ')}`,
    );
  }
  return parsed.data;
}
