import { X509Certificate } from '@peculiar/x509';
import {
  createAttestationVerifier,
  TeeEvidence,
  TeeEvidenceType,
  type TeeEvidenceVerificationResult,
} from '@super-protocol/attestation-wasm/node';

/**
 * The checks that make a cloud root trustworthy, run in Node.
 *
 * This is the Node port of the Chrome extension's `verifyRootCertificate`
 * (`apps/swarm-chrome-extension/src/utils/root-tee-evidence.ts` in swarm-cloud), which is open
 * question Q4 of the design document. The answer measured on 2026-12-27: there is nothing to
 * port but the loader. `@super-protocol/attestation-wasm` ships a Node entry point
 * (`/node`, also the `node` export condition) whose host reads `wasm_exec.js`,
 * `tdx_verifier.wasm`, `sev_snp_verifier.js` and `sev_snp_verifier_bg.wasm` from the package
 * directory with `node:fs` and `pathToFileURL`. The four `chrome.runtime.getURL(...)` options
 * the extension passes are simply dropped; nothing has to be bundled or copied, and the
 * verifier initialises in about 200 ms.
 *
 * The version the extension uses — 0.3.0, with `attestation-common` 0.3.1 — is what this
 * depends on. 0.1.1, named in ADR-002, predates both the SEV-SNP glue and the Azure options
 * the extension's checks pass, so the pin in that ADR is corrected here.
 *
 * These two packages are BUSL-1.1 and are confined to this tool and `verify` (ADR-002,
 * SUP-1260). The `gate`, `node`, `records-mcp` and `dashboard` images must not import them.
 */
export const ROOT_CA_TEE_EVIDENCE_OID = '0.6.9.42.840.113741.1337.6';
export const ROOT_CA_NETWORK_TYPE_OID = '1.3.6.1.3.8888.4';

export interface RootNetworkType {
  /** The trimmed UTF-8 value in the extension, or `null` when it is missing or undecodable. */
  value: string | null;
  /** Fail closed: only the exact, case-sensitive value `trusted` is accepted. */
  trusted: boolean;
}

/**
 * Binding between the quote and the certificate it is embedded in: the first 32 bytes of the
 * quote's report data must equal SHA-256 of the certificate's public key. A match proves the
 * quote was produced for this key and is not replayed from another certificate.
 */
export interface ReportDataBinding {
  matches: boolean;
  publicKeyDigest: string;
  reportData: string;
}

export interface RootQuoteOk {
  ok: true;
  /** True only when every check holds; the officer must not pin a root without it. */
  certificateValid: boolean;
  kind: string;
  networkType: RootNetworkType;
  reportDataBinding: ReportDataBinding;
  result: Record<string, unknown>;
  mrEnclave?: string;
  collateral: { requested: boolean; note: string };
  logs: string[];
}

export interface RootQuoteFailure {
  ok: false;
  error: string;
  networkType: RootNetworkType;
  logs: string[];
}

export type RootQuoteVerdict = RootQuoteOk | RootQuoteFailure;

const MISSING_NETWORK_TYPE: RootNetworkType = { value: null, trusted: false };

export function networkTypeFromCertificate(certificate: X509Certificate): RootNetworkType {
  const extension = certificate.getExtension(ROOT_CA_NETWORK_TYPE_OID);
  if (!extension) return MISSING_NETWORK_TYPE;
  try {
    const value = new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(extension.value)).trim();
    return { value, trusted: value === 'trusted' };
  } catch {
    return MISSING_NETWORK_TYPE;
  }
}

export interface VerifyRootOptions {
  /**
   * Fetch Intel's collateral and check revocation and TCB status. Off means the quote's own
   * integrity and its binding to this key are still verified, offline, which is what a test
   * and an air-gapped review can do.
   */
  collateral?: boolean;
}

export async function verifyRootCertificate(pem: string, options: VerifyRootOptions = {}): Promise<RootQuoteVerdict> {
  let certificate: X509Certificate;
  let networkType = MISSING_NETWORK_TYPE;
  let evidence: Uint8Array;

  try {
    certificate = new X509Certificate(pem);
    networkType = networkTypeFromCertificate(certificate);
    const extension = certificate.getExtension(ROOT_CA_TEE_EVIDENCE_OID);
    if (!extension) {
      return {
        ok: false,
        error: `the root certificate carries no TEE evidence in extension ${ROOT_CA_TEE_EVIDENCE_OID}`,
        networkType,
        logs: [],
      };
    }
    evidence = new Uint8Array(extension.value);
  } catch (error) {
    return { ok: false, error: `the root certificate does not parse: ${message(error)}`, networkType, logs: [] };
  }

  const collateral = options.collateral ?? true;
  try {
    const verifier = await createAttestationVerifier();
    const teeResult = await verifier.verifyTeeEvidence(evidence, {
      tdx: { getCollateral: collateral, checkRevocations: collateral },
      sevSnp: { checkRevocation: collateral },
    });
    const reportDataBinding = await computeReportDataBinding(certificate, teeResult.reportData);

    return {
      ok: true,
      certificateValid: isValid(teeResult, { reportDataBinding, networkType }),
      kind: kindOf(teeResult),
      networkType,
      reportDataBinding,
      result: teeResult.result as unknown as Record<string, unknown>,
      collateral: {
        requested: collateral,
        // The verifier fetches Intel's collateral inside the WASM module and does not hand the
        // bytes back (checked against @super-protocol/attestation-wasm 0.3.0), so a pack cannot
        // carry them yet. `verify` re-running this check needs the network until it can.
        note: collateral
          ? 'collateral was fetched live; the verifier does not expose it, so it is not cached in the pack'
          : 'collateral was not fetched: quote integrity and key binding only',
      },
      logs: teeResult.logs,
    };
  } catch (error) {
    return { ok: false, error: `the TEE quote did not verify: ${message(error)}`, networkType, logs: logsOf(error) };
  }
}

function isValid(
  result: TeeEvidenceVerificationResult,
  checks: { reportDataBinding: ReportDataBinding; networkType: RootNetworkType },
): boolean {
  const integrity = (result.result as { quoteIntegrity?: boolean }).quoteIntegrity === true;
  return integrity && checks.reportDataBinding.matches && checks.networkType.trusted;
}

function kindOf(result: TeeEvidenceVerificationResult): string {
  return TeeEvidenceType[result.evidenceType] ?? String(result.evidenceType);
}

async function computeReportDataBinding(
  certificate: X509Certificate,
  reportData: Uint8Array,
): Promise<ReportDataBinding> {
  const spki = new Uint8Array(certificate.publicKey.rawData);
  const digest = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', spki));
  const prefix = reportData.slice(0, 32);
  return {
    matches: digest.length === prefix.length && digest.every((byte, index) => byte === prefix[index]),
    publicKeyDigest: hex(digest),
    reportData: hex(prefix),
  };
}

/** The decoded evidence, for the kinds the extension distinguishes. Exported for diagnostics. */
export function decodeEvidenceKinds(pem: string): string[] {
  const extension = new X509Certificate(pem).getExtension(ROOT_CA_TEE_EVIDENCE_OID);
  if (!extension) return [];
  const decoded = TeeEvidence.decode(new Uint8Array(extension.value)) as unknown as Record<string, unknown>;
  return Object.entries(decoded)
    .filter(([, value]) => value !== undefined && value !== null)
    .map(([key]) => key);
}

function hex(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('hex');
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function logsOf(error: unknown): string[] {
  const logs = (error as { logs?: unknown })?.logs;
  return Array.isArray(logs) && logs.every((line) => typeof line === 'string') ? logs : [];
}
