/**
 * The private-set-intersection party: one `PsiParty` interface over
 * `@openmined/psi.js` in cardinality mode with `DataStructure::Raw`, the
 * configuration measured in SUP-1239. Nothing from the library leaks out, so
 * the WebAssembly binding can be replaced by a native one without touching the
 * node.
 *
 * Owned by SUP-1246.
 */
export const PACKAGE_NAME = '@cohort-agent/psi';
