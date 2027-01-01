import { createPrivateKey } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createServer, type Server } from 'node:https';
import type { AddressInfo } from 'node:net';
import { cryptoProvider } from '@peculiar/x509';
import {
  type AttestationBundle,
  type DeploymentEvidencePayload,
  sha256Fingerprint,
} from '@super-protocol/swarm-attestation';
import { hexDigest } from '../hash.js';
import { buildIdentityDocument } from '../identity.js';
import { generateNodeKeys, type NodeKeys } from '../keys.js';
import type { IdentityDocument } from '../types.js';
import type { CryptoKey } from '../webcrypto.js';
import { buildBundle, buildPki, buildSiblingLeaf, type Pki, type SignerChallengeFixture } from './evidence-fixtures.js';

/** A hardware-bound evidence signer — the only kind a Cohort Agent peer may present. */
export const HARDWARE_BOUND: SignerChallengeFixture = { type: 'tdx', teeEvidence: true };
/** What every cloud below the SUP-636/SUP-922 floor presents today, azure-test included. */
export const TOKEN_SIGNER: SignerChallengeFixture = { type: 'token' };

export interface FakePeerOptions {
  hostname?: string;
  rootName?: string;
  signerChallenge?: SignerChallengeFixture | undefined;
  /** When the producer says it published the bundle. Defaults to now. */
  issuedAt?: Date;
  /** `sha256/<base64url>` or hex. Defaults to the fixture's own digest. */
  evidenceDigest?: string;
  /** Replaces the identity document wholesale, for the binding checks. */
  identityOverride?: (document: IdentityDocument) => IdentityDocument | null;
  spiffeId?: string;
  instance?: string;
}

/**
 * A local process that behaves like a Cohort Agent node: real TLS, the platform's Deployment
 * Evidence at `/.well-known/swarm-evidence`, an identity document at
 * `/.well-known/cohort-agent/identity.json`.
 *
 * It mirrors production's two-certificate topology: the JWS is signed by the cloud PKI's
 * evidence leaf (the certificate that carries the hardware challenge), while TLS terminates on
 * an unrelated leaf issued under a public CA, whose fingerprint the producer publishes as
 * `payload.certFingerprint`. Rotating the TLS leaf therefore changes nothing about the signer,
 * which is exactly the situation a pinned channel exists to notice.
 *
 * The bundles come from this package's own evidence fixtures (`evidence-fixtures.ts`), which
 * build a cloud PKI and sign a bundle the published verifier accepts.
 */
export class FakePeer {
  readonly hostname: string;
  /** Root of the evidence chain — the one an organization pack pins. */
  readonly rootPem: string;
  /** Root of the TLS chain — the public CA's stand-in. */
  readonly tlsRootPem: string;
  readonly keys: NodeKeys;
  /** Lower-case hex, as an organization pack declares an approved digest. */
  readonly evidenceDigestHex: string;

  readonly #evidencePki: Pki;
  #tlsPki: Pki;
  #server: Server;
  #bundle: AttestationBundle;
  #identity: IdentityDocument | null;
  #evidenceFetches = 0;
  #servesEvidence = true;
  #port = 0;
  #upstream: string | null = null;

  private constructor(args: {
    hostname: string;
    evidencePki: Pki;
    tlsPki: Pki;
    bundle: AttestationBundle;
    identity: IdentityDocument | null;
    keys: NodeKeys;
    evidenceDigestHex: string;
  }) {
    this.hostname = args.hostname;
    this.rootPem = args.evidencePki.root.pem;
    this.tlsRootPem = args.tlsPki.root.pem;
    this.keys = args.keys;
    this.evidenceDigestHex = args.evidenceDigestHex;
    this.#evidencePki = args.evidencePki;
    this.#tlsPki = args.tlsPki;
    this.#bundle = args.bundle;
    this.#identity = args.identity;
    this.#server = createServer();
  }

  static async create(options: FakePeerOptions = {}): Promise<FakePeer> {
    const hostname = options.hostname ?? 'localhost';
    const suffix = Math.random().toString(36).slice(2, 8);
    const [evidencePki, tlsPki] = await Promise.all([
      buildPki(hostname, {
        rootName: options.rootName ?? `cohort-test-cloud-root-${suffix}`,
        signerChallenge: options.signerChallenge === undefined ? HARDWARE_BOUND : options.signerChallenge,
      }),
      buildPki(hostname, { rootName: `cohort-test-tls-root-${suffix}` }),
    ]);

    const bundle = await buildEvidence({
      hostname,
      evidencePki,
      tlsLeaf: tlsPki.leaf,
      ...(options.issuedAt ? { issuedAt: options.issuedAt } : {}),
      ...(options.evidenceDigest ? { evidenceDigest: options.evidenceDigest } : {}),
    });

    const keys = await generateNodeKeys();
    const evidenceDigestHex = hexDigest(servedPayload(bundle).evidenceDigest);
    const built = await buildIdentityDocument({
      hostname,
      evidenceDigest: evidenceDigestHex,
      // The stable id of the deployment this fixture attests to, which is what a real node
      // publishes: the trust domain plus the first 12 hex of its own evidence digest.
      spiffeId: options.spiffeId ?? `spiffe://${hostname}/cohort-agent/node/${evidenceDigestHex.slice(0, 12)}`,
      instance: options.instance ?? 'i-01',
      keys,
    });

    const peer = new FakePeer({
      hostname,
      evidencePki,
      tlsPki,
      bundle,
      identity: options.identityOverride ? options.identityOverride(built) : built,
      keys,
      evidenceDigestHex,
    });
    await peer.#start();
    return peer;
  }

  get port(): number {
    return this.#port;
  }

  get origin(): string {
    return `https://${this.hostname}:${this.#port}`;
  }

  /** The bundle as served, for assertions about what the verifier was handed. */
  get bundle(): AttestationBundle {
    return this.#bundle;
  }

  /**
   * How many times the evidence document has been fetched.
   *
   * The assertion behind "this pass asked the host again rather than answering
   * from a cache", which is the difference between a peer's verdict and the
   * identity provider's (ADR-010 §6).
   */
  get evidenceFetches(): number {
    return this.#evidenceFetches;
  }

  /**
   * Answer the evidence path with a 404 from now on, as a host that publishes no
   * Deployment Evidence does.
   *
   * Not the same as closing the server: the host is up, TLS works, and what is
   * missing is the one document a verification is about.
   */
  stopServingEvidence(): void {
    this.#servesEvidence = false;
  }

  /**
   * Put a real gate behind this peer's TLS, as the cloud gateway does.
   *
   * Everything but `/.well-known/swarm-evidence` is then forwarded to `origin`,
   * so the identity document and the handshake endpoints are the live
   * application's and only the platform's Deployment Evidence stays a fixture —
   * which is the one thing a local process cannot produce, because it is signed
   * by a cloud's PKI against a hardware quote.
   *
   * The node behind the gate has to be configured with this peer's hostname and
   * `evidenceDigestHex`, or the verifier will refuse the document it serves for
   * naming a different deployment — which is the check working.
   */
  forwardTo(origin: string | null): void {
    this.#upstream = origin;
  }

  /**
   * Serves a different TLS leaf from now on, under the same TLS chain.
   *
   * This is the rotation a pinned channel must refuse: the hostname, the chain and the CA are
   * all still valid, and only the certificate the peer terminates TLS with has changed.
   */
  async rotateLeaf(): Promise<void> {
    const rotated = await buildSiblingLeaf(this.#tlsPki, this.hostname);
    this.#tlsPki = { ...this.#tlsPki, leaf: rotated.leaf };
    this.#server.setSecureContext({
      key: await privateKeyPem(rotated.leaf.privateKey),
      cert: rotated.leaf.pem,
      // setSecureContext replaces the whole context, so the intermediate has to be named again
      // or the peer would stop sending it and the chain would fail before the pin does.
      ca: [this.#tlsPki.intermediate.pem],
    });
    this.#server.closeAllConnections();
  }

  /**
   * Publishes a bundle for the TLS leaf currently served, as the platform's producer does
   * within 60 seconds of a certificate renewal.
   *
   * `issuedAt` backdates the new bundle, which is how a cluster space that has just been published
   * is reproduced: the platform pauses the re-signing loop while a space is unpublished and resumes
   * a few seconds after it is published again, so for that moment the space serves a bundle whose
   * age is the time it spent dark (SUP-1281). Calling it again with no argument is the refresh
   * landing.
   */
  async republishForCurrentLeaf(issuedAt?: Date): Promise<void> {
    this.#bundle = await buildEvidence({
      hostname: this.hostname,
      evidencePki: this.#evidencePki,
      tlsLeaf: this.#tlsPki.leaf,
      evidenceDigest: servedPayload(this.#bundle).evidenceDigest,
      ...(issuedAt ? { issuedAt } : {}),
    });
  }

  async close(): Promise<void> {
    this.#server.closeAllConnections();
    await new Promise<void>((resolve) => this.#server.close(() => resolve()));
  }

  async #start(): Promise<void> {
    this.#server = createServer(
      {
        key: await privateKeyPem(this.#tlsPki.leaf.privateKey),
        cert: this.#tlsPki.leaf.pem,
        ca: [this.#tlsPki.intermediate.pem],
      },
      (request, response) => {
        if (request.url === '/.well-known/swarm-evidence') {
          this.#evidenceFetches += 1;
          if (!this.#servesEvidence) {
            response.writeHead(404).end();
            return;
          }
          response.writeHead(200, { 'content-type': 'application/json' });
          response.end(JSON.stringify(this.#bundle));
          return;
        }
        if (this.#upstream !== null) {
          void this.#forward(request, response);
          return;
        }
        if (request.url === '/.well-known/cohort-agent/identity.json') {
          if (this.#identity === null) {
            response.writeHead(404).end();
            return;
          }
          response.writeHead(200, { 'content-type': 'application/json' });
          response.end(JSON.stringify(this.#identity));
          return;
        }
        response.writeHead(404).end();
      },
    );
    await new Promise<void>((resolve) => this.#server.listen(0, '127.0.0.1', () => resolve()));
    this.#port = (this.#server.address() as AddressInfo).port;
  }

  /** Proxy one request to the gate behind this peer, headers and body included. */
  async #forward(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const upstream = this.#upstream;
    if (upstream === null) {
      response.writeHead(502).end();
      return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    try {
      const answer = await fetch(new URL(request.url ?? '/', upstream), {
        method: request.method,
        headers: forwardedHeaders(request.headers),
        ...(chunks.length > 0 ? { body: Buffer.concat(chunks) } : {}),
      });
      const text = await answer.text();
      response.writeHead(answer.status, { 'content-type': answer.headers.get('content-type') ?? 'application/json' });
      response.end(text);
    } catch (error) {
      response.writeHead(502, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: (error as Error).message }));
    }
  }
}

async function buildEvidence(args: {
  hostname: string;
  evidencePki: Pki;
  tlsLeaf: Pki['leaf'];
  issuedAt?: Date;
  evidenceDigest?: string;
}): Promise<AttestationBundle> {
  const tlsFingerprint = await sha256Fingerprint(new Uint8Array(args.tlsLeaf.cert.rawData));
  const { bundle } = await buildBundle({
    hostname: args.hostname,
    pki: args.evidencePki,
    payloadOverride: (payload) => ({
      ...payload,
      certFingerprint: tlsFingerprint,
      ...(args.issuedAt ? { issuedAt: args.issuedAt.toISOString() } : {}),
      ...(args.evidenceDigest ? { evidenceDigest: args.evidenceDigest } : {}),
    }),
  });
  return bundle;
}

function servedPayload(bundle: AttestationBundle): DeploymentEvidencePayload {
  return JSON.parse(
    Buffer.from(bundle.jws.split('.')[1] as string, 'base64url').toString(),
  ) as DeploymentEvidencePayload;
}

async function privateKeyPem(key: CryptoKey): Promise<string> {
  // The fixtures generate certificate keys with @peculiar/webcrypto and register it as
  // @peculiar/x509's provider; only that implementation will export a key it created.
  const pkcs8 = await cryptoProvider.get().subtle.exportKey('pkcs8', key as never);
  return createPrivateKey({ key: Buffer.from(pkcs8), format: 'der', type: 'pkcs8' })
    .export({ type: 'pkcs8', format: 'pem' })
    .toString();
}

/**
 * Connection headers never cross a proxy; everything else does.
 *
 * A cloud gateway relays the caller's headers, and two components behind one recognise a caller by
 * a header: the gate by the admitted session (`x-cohort-session`, SUP-1242) and the Confidential
 * Router by the bearer token (SUP-1248). Forwarding only `content-type` would make every request
 * after the handshake arrive as an anonymous one, so a suite would see a 403 that no node refused.
 */
const HOP_BY_HOP = new Set([
  'connection',
  'content-length',
  'host',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

function forwardedHeaders(incoming: IncomingMessage['headers']): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(incoming)) {
    if (value === undefined || HOP_BY_HOP.has(name)) continue;
    headers[name] = Array.isArray(value) ? value.join(', ') : value;
  }
  headers['content-type'] ??= 'application/json';
  return headers;
}
