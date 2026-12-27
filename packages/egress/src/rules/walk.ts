/** Normalised JSON pointer walking, shared by the structural rules. */

export interface Visited {
  /** Normalised pointer: array indices collapsed to `*`. */
  path: string;
  value: unknown;
  depth: number;
}

export function walkPayload(payload: unknown): Visited[] {
  const out: Visited[] = [];
  const visit = (value: unknown, path: string, depth: number): void => {
    out.push({ path, value, depth });
    if (Array.isArray(value)) {
      for (const item of value) visit(item, `${path}/*`, depth + 1);
      return;
    }
    if (typeof value === 'object' && value !== null) {
      for (const [key, sub] of Object.entries(value as Record<string, unknown>)) {
        visit(sub, `${path}/${key}`, depth + 1);
      }
    }
  };
  visit(payload, '', 0);
  return out;
}
