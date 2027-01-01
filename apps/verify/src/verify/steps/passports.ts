import { narrowingViolations, verifyPassportChain } from '@cohort-agent/passport';
import {
  type IdentityDocument,
  type IdentityKeyEntry,
  importPublicKey as importIdentityKey,
  publishedKeys,
  svidOf,
} from '@cohort-agent/peer-attestation';
import { type PassportClaims, passportClaimsSchema } from '@cohort-agent/schemas';
import { compactVerify, decodeJwt, decodeProtectedHeader } from 'jose';
import { type DisplayNames, fit, handle } from '../brief.js';
import { BUNDLE, type Bundle, messageOf } from '../bundle.js';
import type { StepRecorder } from '../report.js';
import { type Receipt, spanTimes, text } from '../spans.js';

export interface PassportCheckParams {
  bundle: Bundle;
  step: StepRecorder;
  /** One name per party on screen (SUP-1287). */
  names: DisplayNames;
  receipts: readonly Receipt[];
  documents: ReadonlyMap<string, IdentityDocument>;
  window: { startedAt: number; endedAt: number };
}

interface ArchivedToken {
  jti: string;
  token: string;
  claims: PassportClaims;
}

/**
 * Step 6 — every passport chain verifies and narrows monotonically, and the leaf is held by the
 * key that proved the handshake.
 *
 * `verifyPassportChain` is the node's own rule, run again: each link's signature against the
 * identity key of the issuer **the verifier resolved for itself** — here, out of the bundle's
 * verified `identity.json` documents rather than from anything the token names — then the claims,
 * then the adjacency rules, then the narrowing table.
 *
 * The chain is checked before the engine, as ADR-005 fixes the order: a token whose scope was
 * widened mid-chain is a forgery regardless of what any policy would have said about the request
 * it carried, and reporting it as a boundary decision would put the wrong word on screen.
 *
 * The clock is the session's, not the reader's. Every passport in a recorded session has expired
 * by the time anybody verifies it; the question the step answers is whether it was valid when the
 * node that served it accepted it — the instant that node's own `passport.verify` receipt is at,
 * and not the end of the session window (SUP-1441). A chain **nobody** accepted is judged at the
 * instant the bundle records its life ending, the refusal or the supersession, for the same
 * reason: an instant the bundle names beats one derived from the extent of unrelated spans
 * (SUP-1448). `clockOf` is the whole rule.
 *
 * The holder binding is asked of a chain the bundle records being **presented**, for the same
 * reason. A `HandshakeProve` is signed only once the callee has answered the hello with a challenge,
 * and `HandshakeHello` carries the exchange *hash* while the request body travels with the proof
 * (architecture 2.5) — so a chain minted for a handshake that was turned away before the prove round
 * exists with no proof anywhere, in any bundle, for ever. Holding such a chain to one is a missing
 * part no node could supply; `proofFor` is where that line is drawn (SUP-1450).
 */
export async function checkPassports(params: PassportCheckParams): Promise<void> {
  const { step } = params;

  const tokens = readTokens(params);
  if (tokens.length === 0) {
    // A receipt that names a passport the bundle does not carry is a missing part; a session that
    // issued none at all is a session, not a defect.
    const named = params.receipts.some(
      (receipt) => receipt.name === 'passport.issue' || receipt.name === 'passport.verify',
    );
    const line = 'the bundle carries no passport, so there is no chain to walk';
    if (named) step.missing(`${line}, and its receipts name one`);
    else step.notProven(line);
    return;
  }

  const proofs = await readProofs(params);

  const chains = chainsOf(tokens);
  const depths: number[] = [];
  let ended = 0;
  let unnamed = 0;
  let unpresented = 0;
  for (const chain of chains) {
    const clock = clockOf(chain, params.receipts, params.window);
    if (clock.from === 'refused' || clock.from === 'superseded') ended += 1;
    if (clock.from === 'window') unnamed += 1;
    const outcome = await checkChain({ ...params, chain, proofs, clock });
    if (outcome.unpresented) unpresented += 1;
    if (outcome.depth !== undefined) depths.push(outcome.depth);
  }

  // The chains no node accepted, counted once rather than named one by one: a session retries,
  // and a passport minted for an exchange that was then re-issued is a chain nobody ever
  // presented. Neither group is a finding against the bundle — `--verbose` has the instant each
  // chain was judged at, on its own line — but which of the two a chain is in decides what it was
  // held to, so they are counted apart (SUP-1448).
  if (ended > 0) {
    step.notProven(
      `${ended} of ${chains.length} passport chain(s) carry no passport.verify receipt accepting them — a chain a peer refused, or one superseded before it was presented, records none — so each is judged at the instant the bundle records its life ending instead`,
      undefined,
      fit(`${ended} passport chain(s) were never accepted, each judged where the bundle ends its life`),
    );
  }
  if (unnamed > 0) {
    step.notProven(
      `${unnamed} of ${chains.length} passport chain(s) carry no passport.verify receipt accepting them and nothing in the bundle ends their life either, so each is held to the end of the session window ${new Date(params.window.endedAt).toISOString()}`,
      undefined,
      fit(`${unnamed} passport chain(s) with no acceptance on record, held to the end of the session window`),
    );
  }

  // And the one line the chains with no record of being presented fold to. Their own lines name the
  // key and the exchange in `--verbose`; what a frame needs is that there are such chains and why no
  // bundle will ever carry a proof for them (SUP-1450).
  if (unpresented > 0) {
    step.notProven(
      `${unpresented} of ${chains.length} passport chain(s) carry no HandshakeProve signed by the key their leaf is bound to, and no record of them being presented either — the exchange request travels with the proof, so a chain turned away before the prove round was never presented and no proof for it was ever signed`,
      { unpresented, chains: chains.length },
      fit(`${unpresented} passport chain(s) with no record of being presented, so no HandshakeProve was ever signed`),
      UNPRESENTED,
    );
  }

  // The one sentence the closing scene needs out of this step: not which task delegated to whom,
  // which is what `--verbose` is for, but that no link anywhere widened what it was handed. The
  // deepest chain is on the line because "narrows at every link" is only interesting if some
  // chain had more than one.
  if (depths.length > 0) {
    step.headline(
      `${depths.length} passport chain(s) verified and narrowing at every link, deepest depth ${Math.max(...depths)}`,
      undefined,
      `Passport chains narrow at every link, deepest depth ${Math.max(...depths)}`,
    );
  }

  // A ring of links has no leaf — every one of them is somebody's parent — so it yields no chain
  // at all. Reported rather than left out: a passport in the bundle that no chain reaches is a
  // token nothing in this step ever looked at.
  const walked = new Set(chains.flat().map((link) => link.jti));
  for (const token of tokens) {
    if (!walked.has(token.jti)) {
      step.fail(
        `${BUNDLE.token(token.jti)} is part of no chain that ends anywhere; its links name each other`,
        undefined,
        fit(`passport ${handle(token.jti)} is part of no chain that ends anywhere`),
      );
    }
  }
}

/** The links of one assembled chain, by `jti`, so a cycle can be named rather than only stopped. */
function byJtiOf(chain: readonly ArchivedToken[]): Set<string> {
  return new Set(chain.map((link) => link.jti));
}

function readTokens(params: PassportCheckParams): ArchivedToken[] {
  const { bundle, step } = params;
  const tokens: ArchivedToken[] = [];
  for (const jti of bundle.tokenJtis) {
    const token = bundle.text(BUNDLE.token(jti))?.trim();
    if (token === undefined || token.length === 0) {
      step.fail(`${BUNDLE.token(jti)} is empty`, undefined, `passport ${handle(jti)} is empty`);
      continue;
    }
    let claims: unknown;
    try {
      claims = decodeJwt(token);
    } catch (cause) {
      step.fail(
        `${BUNDLE.token(jti)} is not a JWT: ${messageOf(cause)}`,
        undefined,
        fit(`passport ${handle(jti)} is not a JWT`),
      );
      continue;
    }
    const parsed = passportClaimsSchema.safeParse(claims);
    if (!parsed.success) {
      step.fail(
        `${BUNDLE.token(jti)} does not match the published passport claims: ${parsed.error.issues
          .map((issue) => `${issue.path.join('.') || '<root>'}: ${issue.message}`)
          .join('; ')}`,
        undefined,
        fit(`passport ${handle(jti)} does not match the published passport claims`),
      );
      continue;
    }
    if (parsed.data.jti !== jti) {
      step.fail(
        `${BUNDLE.token(jti)} carries jti ${parsed.data.jti}`,
        undefined,
        `passport ${handle(jti)} carries another jti`,
      );
      continue;
    }
    tokens.push({ jti, token, claims: parsed.data });
  }
  return tokens;
}

/**
 * Chains, assembled from the links the bundle carries.
 *
 * A bundle holds every passport of a session, so the chains have to be rebuilt: one per leaf — a
 * link nothing else names as its parent — walked back through `task.parentJti` to a root. A link
 * whose parent is not in the bundle is reported rather than dropped: the chain cannot be checked
 * without it, and an unverifiable chain presented as "no chain" would read as a session that
 * delegated nothing.
 */
function chainsOf(tokens: readonly ArchivedToken[]): ArchivedToken[][] {
  const byJti = new Map(tokens.map((token) => [token.jti, token]));
  const parents = new Set(
    tokens.map((token) => token.claims.task.parentJti).filter((jti): jti is string => jti !== undefined),
  );

  const chains: ArchivedToken[][] = [];
  for (const leaf of tokens) {
    if (parents.has(leaf.jti)) continue;
    const chain: ArchivedToken[] = [leaf];
    // A bundle is a document a stranger hands you and nothing has verified a signature yet, so
    // `task.parentJti` is whatever the tokens say: three links naming each other in a ring would
    // walk forever. The seen set stops at the first repeat and `verifyPassportChain` reports the
    // result as the broken chain it is.
    const seen = new Set<string>([leaf.jti]);
    let current = leaf;
    while (current.claims.task.parentJti !== undefined) {
      const parent = byJti.get(current.claims.task.parentJti);
      if (parent === undefined || seen.has(parent.jti)) break;
      seen.add(parent.jti);
      chain.unshift(parent);
      current = parent;
    }
    chains.push(chain);
  }
  return chains;
}

/** Every `handshake/<peer>.prove.jws`, verified against the identity key of the peer it names. */
async function readProofs(
  params: PassportCheckParams,
): Promise<Map<string, { kid: string; callerHost: string; exchangeHash: string }>> {
  const { bundle, step } = params;
  const proofs = new Map<string, { kid: string; callerHost: string; exchangeHash: string }>();

  for (const key of bundle.under('handshake')) {
    if (!key.endsWith('.prove.jws')) continue;
    const peer = key.slice('handshake/'.length, -'.prove.jws'.length);
    const who = params.names.ofHost(peer);
    const jws = bundle.text(key)?.trim();
    if (jws === undefined || jws.length === 0) {
      step.fail(`${key} is empty`, undefined, fit(`${who}: its stored HandshakeProve is empty`));
      continue;
    }

    let kid: string | undefined;
    try {
      kid = decodeProtectedHeader(jws).kid;
    } catch (cause) {
      step.fail(
        `${key} is not a compact JWS: ${messageOf(cause)}`,
        undefined,
        fit(`${who}: its stored HandshakeProve is not a compact JWS`),
      );
      continue;
    }

    // The document that publishes the key this proof names — in force, or retired with the process
    // lifetime that made it (SUP-1430). A persistent session store keeps the proofs of every
    // lifetime it spans, and the identity key is per process, so matching only the key in force
    // left every proof but the newest attributed to nobody.
    const signer = signerOf(params.documents, kid);
    if (signer === undefined) {
      step.fail(
        `${key} is signed by ${String(kid)}, which no verified identity document in this bundle publishes in force or as a retired per-process key`,
        undefined,
        fit(`${who}: its HandshakeProve is signed by a key no verified document here lists`),
      );
      continue;
    }
    const { document, entry } = signer;

    let binding: { nonce?: unknown; calleeHost?: unknown; callerHost?: unknown; exchangeHash?: unknown };
    try {
      const identityKey = await importIdentityKey(entry.jwk, entry.kid);
      const verified = await compactVerify(jws, identityKey, { algorithms: ['ES256'] });
      binding = JSON.parse(new TextDecoder().decode(verified.payload)) as typeof binding;
    } catch (cause) {
      step.fail(
        `${key} does not verify with ${document.hostname}'s identity key: ${messageOf(cause)}`,
        undefined,
        fit(`${who}: its HandshakeProve does not verify with its own identity key`),
      );
      continue;
    }

    if (binding.callerHost !== document.hostname) {
      step.fail(
        `${key} is signed by ${document.hostname} and names caller ${String(binding.callerHost)}`,
        undefined,
        fit(`${who}: its HandshakeProve names another caller than the host that signed it`),
      );
      continue;
    }
    if (typeof binding.exchangeHash !== 'string' || typeof binding.calleeHost !== 'string') {
      step.fail(
        `${key} does not cover a handshake binding`,
        undefined,
        fit(`${who}: its HandshakeProve does not cover a handshake binding`),
      );
      continue;
    }

    proofs.set(peer, {
      kid: entry.kid,
      callerHost: document.hostname,
      exchangeHash: binding.exchangeHash,
    });
    step.pass(
      `${peer}: HandshakeProve signed by ${document.hostname} with identity key ${entry.kid}${entry.kid === document.keys.identity.kid ? '' : ' (retired with an earlier process lifetime)'}, bound to ${binding.exchangeHash} and callee ${binding.calleeHost}`,
    );
  }

  return proofs;
}

/**
 * The document that publishes one identity key, in force or retired (SUP-1430).
 *
 * Keyed on the `kid` the signature names rather than on the key in force, because a proof and a
 * passport outlive the process that signed them in a persistent session store, and the document
 * that publishes the retired key is the same deployment's — served on the same hostname, bound to
 * the same evidence, with every `kid` held to the thumbprint of the key beside it in step 3.
 */
function signerOf(
  documents: ReadonlyMap<string, IdentityDocument>,
  kid: string | undefined,
): { document: IdentityDocument; entry: IdentityKeyEntry } | undefined {
  if (kid === undefined) return undefined;
  for (const document of documents.values()) {
    const entry = publishedKeys(document, 'identity').find((candidate) => candidate.kid === kid);
    if (entry !== undefined) return { document, entry };
  }
  return undefined;
}

/**
 * The key a workload SVID names: the stable id with a process instance appended (ADR-005 item 1).
 *
 * The instance in force resolves to the key in force; an instance a retired key records resolves
 * to that key. One deployment, several lifetimes, and a passport is checked against the key of the
 * lifetime that issued it.
 */
function issuerOf(
  documents: ReadonlyMap<string, IdentityDocument>,
  svid: string,
  kid: string | undefined,
): { document: IdentityDocument; entry: IdentityKeyEntry } | undefined {
  for (const document of documents.values()) {
    const publishes =
      svidOf(document) === svid ||
      (document.keys.retiredIdentity ?? []).some(
        (entry) => svidOf({ spiffeId: document.spiffeId, instance: entry.instance }) === svid,
      );
    if (!publishes) continue;
    // Among the keys this deployment publishes, the one the link was signed by. The instance
    // segment is pinned by a node's chart and is therefore the same string across every lifetime
    // of a deployment, so the SVID alone does not name a lifetime — the `kid` does, and the
    // caller still refuses a link whose `kid` is not the one it resolved.
    const entry = publishedKeys(document, 'identity').find((candidate) => candidate.kid === kid);
    return { document, entry: entry ?? document.keys.identity };
  }
  return undefined;
}

/**
 * The receipts that name each link of one chain, by `jti` — for the report, never for the clock.
 *
 * `passport.issue` and `passport.verify` are the two spans that name a token, the issuer's and the
 * receiving side's, and a link neither of them names is a delegation the spans do not describe.
 * Which instant the chain is judged at is `acceptedAt`'s question and reads the acceptance alone.
 */
function receiptsNaming(chain: readonly ArchivedToken[], receipts: readonly Receipt[]): Map<string, Receipt[]> {
  const named = new Map<string, Receipt[]>(chain.map((link) => [link.jti, []]));
  for (const receipt of receipts) {
    if (receipt.name !== 'passport.issue' && receipt.name !== 'passport.verify') continue;
    const jti = text(receipt.attributes['token.jti']);
    if (jti === undefined) continue;
    named.get(jti)?.push(receipt);
  }
  return named;
}

/**
 * The instant one chain is judged at: when a node **accepted** it (SUP-1441).
 *
 * Not the end of the session window, which is the extent of every signed span in the bundle: a
 * link lives fifteen minutes (`PASSPORT_MAX_LIFETIME_SECONDS`), and a session an operator stops by
 * hand is open for longer than that by construction, so one `session.stopped` written about
 * nothing this exchange did expired every chain in the bundle.
 *
 * A `passport.verify` that names the leaf and nothing else. The acceptance is the receiving side's
 * own record that it served this chain for this request — `verifiedAttributes`, written only after
 * the node's own `verifyPassportChain` held — so it is the one span in the bundle that says when
 * the chain was in use. The issuer's `passport.issue` sits at `iat` by construction, and judging a
 * chain at its own issuance is the outcome this defect's report ruled out: it can never expire, and
 * a bundle whose acceptance span was dropped would verify more weakly than it does at the window's
 * end. So the issue receipts feed the "no receipt names this link" report and never the clock.
 *
 * The **leaf's** and not the whole chain's, because the chain is the leaf's: one instant serves
 * every link above it. A child never outlives its parent — `issueDelegatedPassport` takes the
 * minimum of its own expiry and the parent's — and never predates it, so an instant inside the
 * leaf's validity is inside every link's. A parent accepted again later belongs to a second
 * delegation of the same task and not to this chain.
 *
 * The latest acceptance rather than the earliest: the claim to support is that the chain was still
 * valid when it was last served, so a bundle recording a use past an expiry is a bundle that says
 * so and the step still refuses it.
 *
 * The exchange hash as well as the `jti`, because a passport is only worth anything for the
 * request it names, and `narrowing.ok` because a refusal is not an acceptance — a refusal carries
 * no `token.jti` at all today (`refusedAttributes`), and a clock must not depend on that staying
 * true. Where none of this matches, the caller holds the chain to the window's end, which is
 * stricter, and says so.
 *
 * Nothing is taken on the bundle's word that a signature does not cover: these are span
 * timestamps, which step 4 holds to the receipt key of the node that wrote them, and they are
 * inside the window for the same reason — the window is their own extent.
 */
function acceptedAt(leaf: ArchivedToken, receipts: readonly Receipt[]): number | undefined {
  let last: number | undefined;
  for (const receipt of receipts) {
    if (receipt.name !== 'passport.verify') continue;
    if (text(receipt.attributes['token.jti']) !== leaf.jti) continue;
    if (text(receipt.attributes['exchange.hash']) !== leaf.claims.exchange.hash) continue;
    if (receipt.attributes['narrowing.ok'] !== true) continue;
    const { endedAt } = spanTimes(receipt);
    if (endedAt !== undefined && (last === undefined || endedAt > last)) last = endedAt;
  }
  return last;
}

/** Where the instant a chain was judged at came from, which is what makes the instant readable. */
type ClockSource = 'accepted' | 'refused' | 'superseded' | 'window';

interface Clock {
  readonly at: number;
  readonly from: ClockSource;
}

/**
 * The instant one chain is judged at, and where in the bundle that instant was read from.
 *
 * An acceptance first (SUP-1441): a chain a node served is judged at the moment that node served
 * it, and nothing else in the bundle is a better answer.
 *
 * A chain **nobody accepted** is the case left open, and it is not rare: `s-cohort`, the opening
 * act each node runs at start-up, is mostly chains that were refused at a boundary or superseded
 * before they were ever presented, and a refused or superseded chain records no acceptance by
 * construction. Held to the end of the session window those read `passport.expired` the moment one
 * unrelated span — a restart's `policy.loaded`, a `session.stopped` — is written more than fifteen
 * minutes after the arc, which is the defect SUP-1441 was filed for, in the shape its fix did not
 * reach (SUP-1448).
 *
 * So the same rule applies once more: judge the chain at an instant the bundle itself names, which
 * for a chain nobody accepted is the instant the bundle records its life **ending** — see
 * `endOfLifeAt`. Where the bundle names neither an acceptance nor an end, the end of the session
 * window remains the instant, which is the stricter one and what every chain was held to before
 * SUP-1441.
 */
function clockOf(chain: readonly ArchivedToken[], receipts: readonly Receipt[], window: { endedAt: number }): Clock {
  const leaf = chain[chain.length - 1] as ArchivedToken;
  const accepted = acceptedAt(leaf, receipts);
  if (accepted !== undefined) return { at: accepted, from: 'accepted' };
  return endOfLifeAt(chain, receipts) ?? { at: window.endedAt, from: 'window' };
}

/**
 * When the bundle records the life of a chain nobody accepted ending (SUP-1448).
 *
 * Two spans end a chain that was never served, and both are the receiving or the issuing node's
 * own signed record of an event later than the chain's own issuance:
 *
 * - **refused** — a `passport.verify` carrying `narrowing.ok: false` for the chain's exchange. The
 *   receiving node wrote it when it turned the chain away, so the chain was presented then and not
 *   after. A refusal carries no `token.jti` (`refusedAttributes`), so the exchange hash is what
 *   matches it, and the exchange is the request a passport is only worth anything for.
 * - **superseded** — a later `passport.issue` for the same exchange by the same issuer naming
 *   another token. The requester minting a second passport for one request is a retry, and the
 *   passport it replaced was never presented after it: Pharma's three passports for one exchange
 *   hash on the recording stand are exactly this.
 *
 * The **earliest** of them, because the first of these events is where the chain's life ended and
 * anything later belongs to whatever replaced it. At or after the leaf's `iat`, and never a span
 * that names a link of this chain: a chain must not be judged at its own issuance, which is the
 * outcome SUP-1441's review ruled out — `passport.issue` sits at `iat`, so a chain judged there
 * can never expire. These instants are another event's, later than the issuance by construction,
 * so a chain whose life ended more than fifteen minutes after it was minted still reads
 * `passport.expired` — the check stays load-bearing, and a refusal recorded past an expiry is
 * still a bundle that says the chain was presented expired.
 *
 * Nothing here rests on an absence. The window's end is still what a chain with no acceptance
 * **and** no recorded end is held to; moving off it takes a signed span saying the chain's life
 * was over, which an adversary who dropped an acceptance span does not thereby gain.
 */
function endOfLifeAt(chain: readonly ArchivedToken[], receipts: readonly Receipt[]): Clock | undefined {
  const leaf = chain[chain.length - 1] as ArchivedToken;
  const mintedAt = leaf.claims.iat * 1000;
  const links = byJtiOf(chain);
  let earliest: Clock | undefined;
  const take = (at: number | undefined, from: 'refused' | 'superseded'): void => {
    if (at === undefined || at < mintedAt) return;
    if (earliest === undefined || at < earliest.at) earliest = { at, from };
  };

  for (const receipt of receipts) {
    if (receipt.name !== 'passport.verify' && receipt.name !== 'passport.issue') continue;
    if (text(receipt.attributes['exchange.hash']) !== leaf.claims.exchange.hash) continue;
    const jti = text(receipt.attributes['token.jti']);
    if (jti !== undefined && links.has(jti)) continue;
    const { endedAt } = spanTimes(receipt);
    if (receipt.name === 'passport.verify') {
      if (receipt.attributes['narrowing.ok'] === false) take(endedAt, 'refused');
      continue;
    }
    if (jti !== undefined && text(receipt.attributes['token.issuer']) === leaf.claims.iss) {
      take(endedAt, 'superseded');
    }
  }

  return earliest;
}

/** The fold the per-chain "no record of it being presented" lines name, and their counted line. */
const UNPRESENTED = 'chains-never-presented';

/**
 * The stored `HandshakeProve` the leaf's holder key signed for the leaf's exchange, and the
 * finding where there is none.
 *
 * The holder is the key the leaf is bound to, and for a chain a node **served** it must be the key
 * that signed the stored proof **for this exchange**: a passport is only worth anything in the
 * hands of the workload it names, for the request it names. One workload proves itself once per
 * round of every handshake it opens, so the key alone does not identify a proof — a chain matched
 * on the key would be matched against whichever leg happened to be filed first.
 *
 * A chain the bundle records **no presentation of** is a different question, and demanding a proof
 * of it was a finding no bundle could ever settle (SUP-1450). The order of one leg is fixed by
 * architecture 2.5: the requester mints the passport for the round *before* the hello
 * (`outbound-handshake.service.ts` archives the chain, then posts the hello), `HandshakeHello`
 * carries only the exchange hash, and the request body travels with `HandshakeProve` — which is
 * signed and archived only after the callee has answered that hello with a challenge. So a
 * handshake turned away before the prove round leaves the minted chain archived, as a refusal a
 * reader can replay must be, and no proof of it anywhere: not lost, never signed. On the recording
 * stand's `s-cohort` that is Pharma's three passports for one exchange, each a leg the Clinic
 * refused at the hello because it could not attest Pharma back, and each reported as a missing part
 * of a bundle that was complete.
 *
 * So the proof is required wherever the bundle records the chain reaching the prove round, and
 * `Clock.from` is the record:
 *
 * - **accepted** and **refused** both say it was presented. The acceptance is self-evident; a
 *   refusal is the callee's `passport.verify` with `narrowing.ok: false`, written by
 *   `PassportService` *after* `inbound-handshake.service.ts` archived the caller's proof, so for a
 *   refused chain the proof provably existed in two parts of the bundle and its absence is a lost
 *   artefact of the SUP-1438 kind. Both stay a missing part. A refusal names no `token.jti`, so it
 *   is matched on the exchange — and it lands on *this* chain only when no later issuance for that
 *   exchange came between, because `endOfLifeAt` takes the earliest of the two and a chain
 *   presented in another chain's place is a supersession. So a refused clock does say this chain
 *   was the one presented.
 * - **superseded** and **window** say nothing of the kind: a retry replaced the chain before it was
 *   presented, or the bundle records nothing about it at all. There the absence is a clause this
 *   bundle cannot reach, reported as one and folded into the count in `checkPassports`.
 *
 * Nothing is taken on trust by that: the chain is still verified, still held to narrowing, and still
 * judged at the instant the bundle names — and a chain nothing records being presented is one no
 * node acted on, so there is no grant for an unproven holder to have obtained. The residual is that
 * dropping the acceptance or refusal span turns a missing part into a reported clause; it is not a
 * new capability, because that span, the refusal and the proof file are written by the same node
 * into the same manifest-hashed part, so whoever can drop one can drop the other (SUP-1450 review).
 */
function proofFor(
  args: {
    step: StepRecorder;
    proofs: ReadonlyMap<string, { kid: string; callerHost: string; exchangeHash: string }>;
    clock: Clock;
  },
  leaf: ArchivedToken,
  where: string,
  shown: string,
): { proof?: { kid: string; callerHost: string; exchangeHash: string }; unpresented: boolean } {
  const proof = [...args.proofs.values()].find(
    (candidate) => candidate.kid === leaf.claims.cnf.jkt && candidate.exchangeHash === leaf.claims.exchange.hash,
  );
  if (proof !== undefined) return { proof, unpresented: false };

  const sameKey = [...args.proofs.values()].some((candidate) => candidate.kid === leaf.claims.cnf.jkt);
  const line = sameKey
    ? `${where}: the key the leaf is bound to signed a proof in this bundle, but none for exchange ${leaf.claims.exchange.hash}`
    : `${where}: no stored HandshakeProve is signed by ${leaf.claims.cnf.jkt}, the key the leaf is bound to`;
  const brief = sameKey
    ? fit(`${shown}: no stored HandshakeProve for exchange ${handle(leaf.claims.exchange.hash)}`)
    : fit(`${shown}: no stored HandshakeProve signed by the key the leaf is bound to`);

  if (args.clock.from === 'accepted' || args.clock.from === 'refused') {
    args.step.missing(line, undefined, brief);
    return { unpresented: false };
  }
  args.step.notProven(
    `${line}, and nothing in this bundle records the chain being presented, so none was ever signed`,
    undefined,
    false,
    UNPRESENTED,
  );
  return { unpresented: true };
}

interface ChainOutcome {
  /** The leaf's delegation depth where the chain verified and narrowed, and nothing otherwise. */
  readonly depth?: number;
  /** Whether the bundle records no presentation of this chain, so it carries no proof (SUP-1450). */
  readonly unpresented: boolean;
}

async function checkChain(
  args: PassportCheckParams & {
    chain: readonly ArchivedToken[];
    proofs: ReadonlyMap<string, { kid: string; callerHost: string; exchangeHash: string }>;
    /** The instant this chain is judged at, and where in the bundle it was read from. */
    clock: Clock;
  },
): Promise<ChainOutcome> {
  const { step, chain } = args;
  const leaf = chain[chain.length - 1] as ArchivedToken;
  const where = `task ${leaf.claims.task.id} (${chain.map((link) => link.jti).join(' -> ')})`;
  // The task, and nothing about which links it was assembled from: a frame has the task handle to
  // tell one chain from another, and `--verbose` has the chain itself.
  const shown = `task ${handle(leaf.claims.task.id)}`;

  if (chain[0]?.claims.task.depth !== 0) {
    const first = chain[0];
    const cycle =
      first !== undefined &&
      first.claims.task.parentJti !== undefined &&
      byJtiOf(chain).has(first.claims.task.parentJti);
    step.missing(
      cycle
        ? `${where}: the links name each other in a cycle, so there is no chain to walk back`
        : `${where}: the chain's root is not in the bundle, so narrowing cannot be checked back to the originating request`,
      undefined,
      cycle
        ? fit(`${shown}: the links name each other in a cycle, so there is no chain to walk back`)
        : fit(`${shown}: the chain's root is not in the bundle, so narrowing cannot be checked back`),
    );
    return { unpresented: false };
  }

  const holder = proofFor(args, leaf, where, shown);

  // The receipts of this chain, read once: a link no receipt names at all is reported below.
  const named = receiptsNaming(chain, args.receipts);
  // The clock: when a node accepted this chain, where the bundle records its life ending if
  // nobody did, and the end of the window where it records neither. That no acceptance names a
  // chain is stated once for the step, in `checkPassports`.
  const { clock } = args;
  const now = clock.at;

  const verdict = await verifyPassportChain({
    chain: chain.map((link) => link.token),
    audience: leaf.claims.aud,
    exchangeHash: leaf.claims.exchange.hash,
    holderKid: holder.proof?.kid ?? leaf.claims.cnf.jkt,
    resolveIssuer: async (svid, kid) => {
      // The SVID carries the per-process instance (ADR-005 item 1), so a passport issued in an
      // earlier lifetime of a deployment names an instance its current document no longer
      // publishes — and the retired identity keys carry the instance they were in force for,
      // which is what resolves it (SUP-1430).
      const issuer = issuerOf(args.documents, svid, kid);
      if (issuer === undefined) {
        return { ok: false, detail: `no verified identity document in this bundle publishes ${svid}` };
      }
      return {
        ok: true,
        issuer: {
          svid,
          jwk: issuer.entry.jwk,
          kid: issuer.entry.kid,
          source: 'attested-peer',
        },
      };
    },
    // When this chain was accepted, not the end of the session window and not the moment the
    // bundle is read (SUP-1441).
    now: new Date(now),
  });

  if (!verdict.ok) {
    // Which instant refused it, on the clock lines only: "the link expired at 1798777099" is a
    // number a reader cannot place without the one it was compared against.
    const judged =
      verdict.reason === 'passport.expired' || verdict.reason === 'passport.not-yet-valid'
        ? `, as of ${asOf(clock)}`
        : '';
    step.fail(
      `${where}: ${verdict.reason} at link ${verdict.link ?? 0} — ${verdict.detail}${judged}`,
      undefined,
      fit(`${shown}: ${verdict.reason} at link ${verdict.link ?? 0} — ${verdict.detail}`),
    );
    return { unpresented: holder.unpresented };
  }

  // `verifyPassportChain` already refuses a widened link; saying which bound moved is what makes
  // the line a diagnosis rather than a verdict, so the table is read once more for the print.
  const moves: string[] = [];
  for (let index = 1; index < chain.length; index += 1) {
    const parent = (chain[index - 1] as ArchivedToken).claims.scope;
    const child = (chain[index] as ArchivedToken).claims.scope;
    if (narrowingViolations(parent, child).length > 0) {
      step.fail(
        `${where}: link ${index} widens the scope it was delegated`,
        undefined,
        fit(`${shown}: link ${index} widens the scope it was delegated`),
      );
      return { unpresented: holder.unpresented };
    }
    moves.push(`k≥${child.kMin} width≥${child.roundingWidthMin}`);
  }

  const audience = [...args.documents.entries()].find(([, document]) => svidOf(document) === leaf.claims.aud);
  if (audience === undefined) {
    step.notProven(
      `${where}: the leaf is addressed to ${leaf.claims.aud}, which no node in this bundle publishes`,
      undefined,
      fit(`${shown}: the leaf is addressed to a node this bundle does not publish`),
    );
  }

  step.pass(
    `${where}: ${chain.length} link(s), depth ${leaf.claims.task.depth}, scope k≥${leaf.claims.scope.kMin}..${leaf.claims.scope.kMax} width≥${leaf.claims.scope.roundingWidthMin}, monotone${moves.length > 0 ? ` (${moves.join(' -> ')})` : ''}, valid as of ${asOf(clock)}`,
  );

  // The receipts both sides wrote about this chain must name it, or the spans describe a
  // delegation the bundle does not carry.
  for (const link of chain) {
    if ((named.get(link.jti) ?? []).length === 0) {
      step.notProven(
        `${where}: no passport.issue or passport.verify receipt names link ${link.jti}`,
        undefined,
        fit(`${shown}: no passport receipt names link ${handle(link.jti)}`),
      );
    }
  }

  return { depth: leaf.claims.task.depth, unpresented: holder.unpresented };
}

/** The instant a chain was judged at, and where it came from. */
function asOf(clock: Clock): string {
  const at = new Date(clock.at).toISOString();
  switch (clock.from) {
    case 'accepted':
      return `${at}, when this chain was last accepted`;
    case 'refused':
      return `${at}, when a peer refused this chain, as no node's acceptance of it is on record`;
    case 'superseded':
      return `${at}, when a later passport for the same exchange superseded this chain, as no node's acceptance of it is on record`;
    default:
      return `${at}, the end of the session window, as neither an acceptance of this chain nor the end of its life is on record`;
  }
}
