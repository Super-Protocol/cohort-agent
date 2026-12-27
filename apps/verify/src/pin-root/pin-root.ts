import { writeFile } from 'node:fs/promises';
import {
  hexDigest,
  type JsonValue,
  PinnedChannel,
  type PinnedChannelOptions,
  type PinnedRoot,
  sha256Of,
  sha256OfJson,
} from '@cohort-agent/peer-attestation';
import { X509Certificate } from '@peculiar/x509';
import { type DeploymentEvidencePayload, verifyHostname } from '@super-protocol/swarm-attestation';
import { verifyRootCertificate } from './root-quote.js';

const EVIDENCE_PATH = '/.well-known/swarm-evidence';

export interface PinRootParams {
  /** Control-plane hostname of the cloud whose root is being pinned. */
  hostname: string;
  /** The cloud's name in the pack; defaults to the hostname. */
  cloud?: string;
  /** Who ran the command. Recorded in the pack for the officer to sign. */
  operator: string;
  /** Where to write the pinned-root entry. */
  out?: string;
  /** Skip the collateral-backed TCB and revocation checks (offline run). */
  offline?: boolean;
  write?: (path: string, contents: string) => Promise<void>;
  now?: () => number;
  /**
   * How the channel to the cloud is opened. Production clouds answer on 443 with publicly
   * trusted certificates; the tests reach a local process. Nothing it can carry skips a check.
   */
  channelOptions?: Partial<PinnedChannelOptions>;
}

export type PinRootResult =
  | { ok: true; root: PinnedRoot; report: string[] }
  | { ok: false; report: string[]; error: string };

/**
 * `cohort-agent policy pin-root <cloud-hostname>`.
 *
 * Fetches a cloud's Deployment Evidence over a pinned channel, takes the root of the chain it
 * presents, and verifies the TEE quote embedded in that root certificate together with the
 * network-type extension before writing it out for the privacy officer to sign (ADR-001 item 4,
 * architecture section 2.6).
 *
 * The chain is verified against the candidate root itself: at pin time there is nothing else to
 * verify it against, and what makes the root trustworthy is the quote, not another list. This
 * is the only place a root can enter an organization pack, it is a human-run command, and its
 * output is inert until the officer signs it.
 */
export async function pinRoot(params: PinRootParams): Promise<PinRootResult> {
  const report: string[] = [];
  const now = params.now ?? (() => Date.now());
  const channel = new PinnedChannel({ hostname: params.hostname, ...params.channelOptions });

  try {
    const response = await channel.fetch(`${channel.origin}${EVIDENCE_PATH}`, {
      headers: { accept: 'application/json' },
    });
    if (!response.ok) {
      return { ok: false, report, error: `${params.hostname} answered ${response.status} for ${EVIDENCE_PATH}` };
    }
    const body = await response.text();
    const bundle = JSON.parse(body) as { certChain?: unknown };
    const chain = Array.isArray(bundle.certChain) ? (bundle.certChain as string[]) : [];
    const candidate = chain.at(-1);
    if (!candidate) {
      return { ok: false, report, error: 'the bundle carries no certificate chain' };
    }
    report.push(`fetched evidence from ${params.hostname} over a channel pinned to ${channel.fingerprint}`);

    const verified = await verifyHostname({
      hostname: params.hostname,
      observedTlsFingerprint: channel.fingerprint ?? undefined,
      trustedRoots: [{ name: 'candidate', pem: candidate }],
      maxBundleAge: 5 * 60_000,
      fetcher: async () => new Response(body, { status: 200, headers: { 'content-type': 'application/json' } }),
      now: new Date(now()),
    });
    if (!verified.ok) {
      return { ok: false, report, error: `the evidence does not verify against its own chain: ${verified.reason}` };
    }
    report.push(`chain, JWS, freshness and channel binding verified (${verified.channelBinding} binding)`);
    report.push(
      `evidence signer: ${verified.signerBinding.kind}, ${
        verified.signerBinding.hardwareBound ? 'hardware-bound' : 'NOT hardware-bound'
      }`,
    );

    const quote = await verifyRootCertificate(candidate, { collateral: !params.offline });
    if (!quote.ok) {
      return { ok: false, report, error: quote.error };
    }
    report.push(`root TEE quote: ${quote.kind}`);
    report.push(
      `policy: ${Object.entries(quote.checks)
        .map(([clause, value]) => `${clause}=${value}`)
        .join(', ')}`,
    );
    report.push(`network type: ${quote.networkType.value ?? '<missing>'}`);
    if (quote.mrEnclave) report.push(`measurement: ${quote.mrEnclave}`);
    if (!quote.certificateValid) {
      return {
        ok: false,
        report,
        error: `the root certificate did not pass every check and must not be pinned: ${quote.unmet.join(', ')}`,
      };
    }

    const certificate = new X509Certificate(candidate);
    const root: PinnedRoot = {
      cloud: params.cloud ?? params.hostname,
      name: certificate.subject,
      pem: candidate,
      fingerprint: await sha256Of(new Uint8Array(certificate.rawData)),
      quoteVerdict: {
        verified: true,
        kind: quote.kind,
        networkType: quote.networkType.value ?? '',
        ...(quote.mrEnclave ? { mrEnclave: quote.mrEnclave } : {}),
        // Every clause the officer is signing off on, named. A reader of the pack can tell
        // which checks were run without re-running them.
        checks: quote.checks,
        verdictHash: await sha256OfJson(quote.result as JsonValue),
      },
      pinnedBy: params.operator,
      pinnedAt: new Date(now()).toISOString(),
    };

    if (params.out) {
      const write = params.write ?? ((path: string, contents: string) => writeFile(path, contents, 'utf8'));
      await write(params.out, `${JSON.stringify(root, null, 2)}\n`);
      report.push(`written to ${params.out}; it does nothing until the privacy officer signs the pack`);
    }

    // Printed so an operator pinning a peer cloud can tell at a glance which deployment digest
    // that cloud is currently attesting to, which is the next thing the officer approves.
    if (verified.kind === 'DeploymentEvidence') {
      report.push(
        `observed deployment digest: ${hexDigest((verified.payload as DeploymentEvidencePayload).evidenceDigest)}`,
      );
    }

    return { ok: true, root, report };
  } catch (error) {
    return { ok: false, report, error: error instanceof Error ? error.message : String(error) };
  } finally {
    await channel.close();
  }
}
