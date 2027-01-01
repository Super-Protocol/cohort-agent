import type { NodeFacts, StandardId } from '@cohort-agent/schemas';
import { operator } from '@/copy/operator';
import { shorten } from '@/lib/identifiers';
import { countOf, type StandardFact } from '@/lib/operator';
import { fill } from '@/lib/product/compose';

/**
 * The node's facts document as the Overview's rows (ADR-010 §9, SUP-1387).
 *
 * This is the whole seam between "a fact the node serves" and "a line a person
 * reads", and it is in `lib` with a test for the reason every projection on this
 * surface is: the node serves `tools: ['search_notes', …]`, `receipts: 412` and
 * an ISO instant, and the words `3 tools`, `412 receipts` and `2 h ago` are the
 * dashboard's — no English goes into the measured node image, where a copy edit
 * would move the digest and re-pin the listing (SUP-1292).
 *
 * Two rules it keeps, and both are about what it must *not* do:
 *
 * 1. **It invents nothing.** A `null` from the node becomes a row with no facts,
 *    which the page draws as "not in this deployment" and nothing else. An absent
 *    field — a library version this process could not resolve, an issuer on a
 *    deployment with no identity provider — drops its line and keeps the rest.
 *    There is no default anywhere in this file.
 * 2. **It links only to a screen that exists.** A row whose screen this release
 *    does not serve has no link, because a control that does nothing is what made
 *    the first console read as a mock-up (SUP-1344).
 */

/**
 * The reading order of the table, which is the order the reviewed frames show.
 *
 * In the projection rather than in the document: an order is presentation, and
 * the node has no business deciding which standard a reader meets first.
 *
 * A position **per id**, and the rows are its own keys: `Record<StandardId, …>`
 * is exhaustive, so a standard added to the contract and forgotten here is a type
 * error rather than a row missing from the one canonical place — the same
 * guarantee iterating the document's `STANDARD_IDS` would give, without the
 * value import.
 *
 * **Type-only imports, and that is load-bearing.** `@cohort-agent/schemas`'s
 * barrel re-exports `registry.js`, which reads `node:fs`, `node:path` and
 * `node:url`; every other value import of this package in the dashboard is under
 * `server/`. `lib/` is the layer the stories reach, so a value import here fails
 * `pnpm run build-review` the moment a story renders the projection — which is
 * exactly the story the shipped table needed (Design Engineer, 2026-12-31).
 */
const POSITION: Record<StandardId, number> = {
  mcp: 0,
  a2a: 1,
  spiffe: 2,
  oauth: 3,
  cedar: 4,
  guardrails: 5,
  rats: 6,
  otel: 7,
};

/**
 * Where each standard acts, as far as this release serves a screen for it.
 *
 * The operator console grows a page at a time, so four of the eight have nowhere
 * to go yet and are deliberately absent here rather than pointed at a page that
 * would 404. The four that are here are the screens this product ships today.
 *
 * `rats` had a link until SUP-1400: `/console#peers`, the fragment the read-only
 * console's peer table answers to. A deployment with an identity provider has the
 * operator console's boundary editor on that path and no peer table on it, so the
 * fragment named an element the screen does not have — and a label that sends a
 * reader looking for something is the thing SUP-1387 removed. SUP-1419 gives it
 * somewhere to go: `/console/peers` is the screen where an inspection's four
 * checks are read, which is exactly what this row is about.
 */
const WHERE: Partial<Record<StandardId, { href: string; where: StandardFact['where'] }>> = {
  /** The boundary sentence and the Cedar beside it, with the editor on it. */
  cedar: { href: '/console', where: 'boundary' },
  /** The four checks of an inspection, and the versions this organization approved. */
  rats: { href: '/console/peers', where: 'peers' },
  /** Every envelope that crossed, by schema, on the sessions this node took part in. */
  a2a: { href: '/sessions', where: 'sessions' },
  /** The receipts themselves, and what `verify` concluded over them. */
  otel: { href: '/receipts', where: 'receipts' },
};

export function standardFactsOf(document: NodeFacts, now: Date = new Date()): StandardFact[] {
  return (Object.keys(POSITION) as StandardId[])
    .sort((left, right) => POSITION[left] - POSITION[right])
    .map((id) => ({ id, facts: linesOf(document, id, now), ...WHERE[id] }));
}

/**
 * The lines of one row, in the order the row reads them out.
 *
 * `null` where the node served none: the row then says so, and the `NoModel`
 * story is the case that makes the other seven worth reading.
 */
function linesOf(document: NodeFacts, id: StandardId, now: Date): string[] | null {
  const copy = operator.overview.facts;
  const standards = document.standards;

  switch (id) {
    case 'cedar': {
      const cedar = standards.cedar;
      if (cedar === null) return null;
      return [
        ...line(copy.cedarEngine, cedar.engineVersion, 'version'),
        fill(copy.cedarLanguage, { version: cedar.languageVersion }),
        fill(copy.meaningHash, { hash: shorten(cedar.policyHash, 'policyHash') }),
        ...(cedar.generation === undefined ? [] : [fill(copy.generation, { generation: cedar.generation })]),
      ];
    }
    case 'rats': {
      const rats = standards.rats;
      if (rats === null) return null;
      return [
        fill(copy.cloud, { cloud: rats.cloud, build: rats.cloudBuild }),
        fill(copy.evidence, { digest: shorten(rats.evidenceDigest, 'digest') }),
        ...(rats.lastObservedBy === undefined
          ? []
          : [
              fill(copy.lastObservedBy, {
                peer: rats.lastObservedBy.hostname,
                ago: since(rats.lastObservedBy.at, now),
              }),
            ]),
      ];
    }
    case 'oauth': {
      const oauth = standards.oauth;
      if (oauth === null) return null;
      return [
        // A profile this version of the console has no words for is shown as the
        // node spelled it: the token is a fact, and an unrecognised one is still
        // truer on screen than nothing.
        copy.profiles[oauth.profile as keyof typeof copy.profiles] ?? oauth.profile,
        fill(copy.specification, { specification: oauth.specification }),
        ...line(copy.issuer, oauth.issuer === undefined ? undefined : withoutScheme(oauth.issuer), 'issuer'),
        ...line(copy.client, oauth.clientId, 'client'),
      ];
    }
    case 'otel': {
      const otel = standards.otel;
      if (otel === null) return null;
      return [
        ...line(copy.otelSdk, otel.sdkVersion, 'version'),
        /* A key id has no kind of its own in `PREFIX_LENGTH`, and eight is the
           prefix every identifier that is not a deployment digest is shown at —
           the fingerprint's length, and the one a reader already matches by. */
        fill(copy.receiptKey, { kid: shorten(otel.receiptKeyKid, 'fingerprint') }),
        countOf(otel.receipts, operator.counts.receipts),
      ];
    }
    case 'mcp': {
      const mcp = standards.mcp;
      if (mcp === null) return null;
      return [
        mcp.server,
        ...line(copy.mcpSdk, mcp.sdkVersion, 'version'),
        countOf(mcp.tools.length, operator.counts.tools),
      ];
    }
    case 'a2a': {
      const a2a = standards.a2a;
      if (a2a === null) return null;
      return [
        ...line(copy.a2aSdk, a2a.sdkVersion, 'version'),
        fill(copy.agentCard, { version: a2a.protocolVersion }),
        countOf(a2a.schemas.length, operator.counts.schemas),
      ];
    }
    case 'spiffe': {
      const spiffe = standards.spiffe;
      if (spiffe === null) return null;
      // The id whole, because it is the Cedar principal and a reader matching it
      // against a passport needs every segment of it.
      return [spiffe.spiffeId, fill(copy.instance, { instance: spiffe.instance })];
    }
    case 'guardrails': {
      const guardrails = standards.guardrails;
      if (guardrails === null) return null;
      /* `lastOutcome` is served and deliberately not drawn here: what the rails
         did to one completion is a receipt, and the Session Room and the model
         call are where a run is read. This row is what the deployment runs. */
      return [
        fill(copy.guardrailsLibrary, { version: guardrails.version }),
        fill(copy.guardrailsConfig, { hash: shorten(guardrails.configHash, 'policyHash') }),
      ];
    }
  }
}

/** One line, or none at all where the node could not establish the value. */
function line(template: string, value: string | undefined, key: string): string[] {
  return value === undefined ? [] : [fill(template, { [key]: value })];
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * How long ago the node's instant was, coarsely.
 *
 * The node serves the instant and this is the age of it, computed **where the
 * page renders** — today that is the dashboard container of the same Pod, beside
 * the node, which is as good a clock as this product has (a node that served a
 * countdown would be serving a value stale the moment it was written). It is
 * written as a pure function of `now` so it holds wherever it is called from:
 * a client screen would pass the browser's clock and get the same answer shape.
 *
 * Coarse on purpose: the fact behind "last observed by" is whether a peer read
 * this node's evidence recently, and a minute-accurate age of somebody else's
 * observation is a precision the screen cannot justify. A clock running ahead of
 * the node's reads `just now` rather than a negative age.
 */
export function since(instant: string, now: Date = new Date()): string {
  const elapsed = now.getTime() - Date.parse(instant);
  if (!Number.isFinite(elapsed) || elapsed < MINUTE) return operator.since.now;
  if (elapsed < HOUR) return fill(operator.since.minutes, { n: Math.floor(elapsed / MINUTE) });
  if (elapsed < DAY) return fill(operator.since.hours, { n: Math.floor(elapsed / HOUR) });
  return fill(operator.since.days, { n: Math.floor(elapsed / DAY) });
}

/** An issuer as a reader checks it: the host and the realm, without the scheme. */
function withoutScheme(url: string): string {
  return url.replace(/^https?:\/\//, '');
}
