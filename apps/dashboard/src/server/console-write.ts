import type { WriteRefused } from './console-boundary';

/**
 * A refusal the node answered a write with, relayed to the browser whole.
 *
 * Status code *and* body, because the screen acts on both: a 409 carries the
 * hash in force and the console re-reads the boundary against it, a 422 carries
 * the field and the console shows it, and a 404 is a deployment that applies
 * nothing and gets the read-only screen (ADR-010 appendix, Q19). Flattening them
 * into one error would leave the officer with a message and no next step on the
 * one surface where the next step is the product.
 */
export function refusedAnswer(refused: WriteRefused): Response {
  const { http, ...body } = refused;
  return Response.json(body, { status: http, headers: { 'cache-control': 'no-store' } });
}
