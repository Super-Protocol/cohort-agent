import type { VerifyErr, VerifyStage } from './types.js';

export function fail(stage: VerifyStage, reason: string): VerifyErr {
  return { ok: false, stage, reason };
}
