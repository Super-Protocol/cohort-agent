/**
 * Test support for peer attestation, exported so the services that consume this package test
 * against the same fakes rather than against hand-written bundles of their own.
 *
 * Nothing here runs in production: the entry point exists only because `apps/gate`,
 * `apps/node` and `apps/verify` all need a peer that serves real TLS and a real evidence
 * bundle. The bundles are built by `evidence-fixtures.ts`, this package's own cloud PKI.
 */
export { type BuildPkiOptions, buildPki, type Pki } from './evidence-fixtures.js';
export { FakePeer, type FakePeerOptions, HARDWARE_BOUND, TOKEN_SIGNER } from './fake-peer.js';
export { type BuildPackOptions, type BuiltPack, buildPack } from './pack.js';
