/**
 * The header the middleware puts the current path in, on its own.
 *
 * Next gives a layout no way to know which path it is rendering, and the door is
 * in the root layout (`console-gate.ts`): a gate that could not tell which page
 * it was in front of would redirect the sign-in page to itself. The constant is
 * its own module so that neither side imports the other — the middleware runs on
 * the edge runtime and the gate reads the session store, and an import between
 * them would pull one runtime's code into the other's bundle.
 */
export const PATHNAME_HEADER = 'x-cohort-pathname';
