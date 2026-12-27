/**
 * The header an admitted caller presents on every request after the handshake.
 *
 * The gate owns it (`SESSION_HEADER`, SUP-1242) and the node repeats the name rather than
 * importing it: `@cohort-agent/gate` is a dev dependency of this app, present only so the
 * end-to-end suites can stand a gate up in-process, and a production import of it would put the
 * gate's module graph in the node's image.
 */
export const SESSION_HEADER = 'x-cohort-session';
