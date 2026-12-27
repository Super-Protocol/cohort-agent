import { X509Certificate } from '@peculiar/x509';
import { verifyMrEnclaveSignature } from '@super-protocol/attestation-common';
import {
  type AzureSevSnpEvidenceVerificationResult,
  type AzureTdxEvidenceVerificationResult,
  calculateSnpSingleCoreMrEnclave,
  createAttestationVerifier,
  describeTdxTcbStatus,
  type SevSnpEvidenceVerificationResult,
  type SevSnpVerificationResult,
  type TdxEvidenceVerificationResult,
  type TdxTcbStatus,
  TdxTcbStatusSeverity,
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
 * The **policy** is the extension's, clause for clause, including the ones a reader would not
 * guess from "the quote verifies": the TCB status severities, the measurement's signature in
 * Super Protocol's registry, and — for an Azure confidential VM, which is what the floor
 * clouds run — Microsoft Azure Attestation's verdict on the paravisor and the paravisor not
 * being in debug mode. Nothing else proves an Azure paravisor is Azure's, because Microsoft
 * does not publish its measurement.
 *
 * The version is 0.3.0, with `attestation-common` 0.3.1 — what the extension depends on. 0.1.1,
 * named in ADR-002, predates both the SEV-SNP glue and the Azure options these checks need.
 *
 * These two packages are BUSL-1.1 and are confined to this tool and `verify` (ADR-002,
 * SUP-1260). The `gate`, `node`, `records-mcp` and `dashboard` images must not import them.
 */
export const ROOT_CA_TEE_EVIDENCE_OID = '0.6.9.42.840.113741.1337.6';
export const ROOT_CA_NETWORK_TYPE_OID = '1.3.6.1.3.8888.4';

/**
 * The Microsoft Azure Attestation instance asked about an Azure confidential VM. The VM picks
 * a regional instance for itself and that choice is not carried in the evidence; MAA's verdict
 * does not depend on which instance is asked. Same default as the extension.
 */
export const DEFAULT_MAA_ENDPOINT = 'https://sharedeus.eus.attest.azure.net';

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

/**
 * One clause of the policy. `'not-evaluated'` is not a pass: an offline run cannot reach
 * Intel's collateral, Super Protocol's measurement registry or MAA, so those clauses are
 * reported as unevaluated and the certificate is not valid until they have been.
 */
export type ClauseResult = boolean | 'not-evaluated';

/** Only the clauses that apply to the evidence kind appear. */
export type RootPolicyReport = Partial<
  Record<
    | 'quoteIntegrity'
    | 'attestationReportIntegrity'
    | 'certChainRevocation'
    | 'tdxTcbStatus'
    | 'qeTcbStatus'
    | 'mrEnclaveTrusted'
    | 'azureCompliant'
    | 'debugDisabled'
    | 'reportDataBinding'
    | 'networkTypeTrusted',
    ClauseResult
  >
>;

export interface RootQuoteOk {
  ok: true;
  /** True only when every applicable clause holds. The officer must not pin a root without it. */
  certificateValid: boolean;
  kind: string;
  checks: RootPolicyReport;
  /** The clauses that did not hold, or could not be evaluated, in the order they were checked. */
  unmet: string[];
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
   * Reach the network: Intel's collateral and revocation lists, Super Protocol's measurement
   * registry, and Microsoft Azure Attestation. With it off the quote's own integrity and its
   * binding to this key are still verified — which is what a test and an air-gapped review can
   * do — but the clauses that need those services are reported `'not-evaluated'` and the
   * certificate does not come out valid.
   */
  collateral?: boolean;
  maaEndpoint?: string;
  maaTimeoutMs?: number;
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

  const online = options.collateral ?? true;
  try {
    const verifier = await createAttestationVerifier();
    const teeResult = await verifier.verifyTeeEvidence(evidence, {
      tdx: { getCollateral: online, checkRevocations: online },
      sevSnp: { checkRevocation: online },
      azure: {
        maa: online,
        maaEndpoint: options.maaEndpoint ?? DEFAULT_MAA_ENDPOINT,
        timeoutMs: options.maaTimeoutMs ?? 30_000,
      },
    });
    const reportDataBinding = await computeReportDataBinding(certificate, teeResult.reportData);
    const measurement = await readMeasurement(verifier, evidence, teeResult, online);
    const checks = policyFor(teeResult, {
      online,
      reportDataMatches: reportDataBinding.matches,
      networkTypeTrusted: networkType.trusted,
      mrEnclaveTrusted: measurement.trusted,
    });
    const unmet = Object.entries(checks)
      .filter(([, value]) => value !== true)
      .map(([clause, value]) => (value === 'not-evaluated' ? `${clause} (not evaluated)` : clause));

    return {
      ok: true,
      certificateValid: unmet.length === 0,
      kind: TeeEvidenceType[teeResult.evidenceType] ?? String(teeResult.evidenceType),
      checks,
      unmet,
      networkType,
      reportDataBinding,
      result: teeResult.result as unknown as Record<string, unknown>,
      ...(measurement.mrEnclave ? { mrEnclave: measurement.mrEnclave } : {}),
      collateral: {
        requested: online,
        // The verifier fetches Intel's collateral inside the WASM module and does not hand the
        // bytes back (checked against @super-protocol/attestation-wasm 0.3.0), so a pack cannot
        // carry them yet. `verify` re-running the full check needs the network until it can.
        note: online
          ? 'collateral, measurement registry and MAA were reached live; the verifier does not expose the collateral, so it is not cached in the pack'
          : 'offline run: quote integrity and key binding only',
      },
      logs: teeResult.logs,
    };
  } catch (error) {
    return { ok: false, error: `the TEE quote did not verify: ${message(error)}`, networkType, logs: logsOf(error) };
  }
}

interface PolicyInputs {
  online: boolean;
  reportDataMatches: boolean;
  networkTypeTrusted: boolean;
  mrEnclaveTrusted: ClauseResult;
}

/** The extension's policy, one branch per evidence kind. */
function policyFor(result: TeeEvidenceVerificationResult, inputs: PolicyInputs): RootPolicyReport {
  const shared = {
    mrEnclaveTrusted: inputs.mrEnclaveTrusted,
    reportDataBinding: inputs.reportDataMatches,
    networkTypeTrusted: inputs.networkTypeTrusted,
  } satisfies RootPolicyReport;
  const online = (value: boolean): ClauseResult => (inputs.online ? value : 'not-evaluated');

  if (isTdx(result)) {
    const tdx = result.result;
    return {
      quoteIntegrity: tdx.quoteIntegrity === true,
      certChainRevocation: online(tdx.certChainRevocationStatusOk === true),
      tdxTcbStatus: online(tcbSeverityAcceptable(tdx.tdxTcbStatus)),
      qeTcbStatus: online(tcbSeverityAcceptable(tdx.qeTcbStatus)),
      ...shared,
    };
  }

  if (isAzureTdx(result)) {
    const { azure, ...tdx } = result.result;
    return {
      quoteIntegrity: tdx.quoteIntegrity === true,
      certChainRevocation: online(tdx.certChainRevocationStatusOk === true),
      tdxTcbStatus: online(tcbSeverityAcceptable(tdx.tdxTcbStatus)),
      qeTcbStatus: online(tcbSeverityAcceptable(tdx.qeTcbStatus)),
      azureCompliant: inputs.online ? azure.maa?.azureCompliant === true : 'not-evaluated',
      debugDisabled: azure.tdDebug === false,
      ...shared,
    };
  }

  if (isSevSnp(result)) {
    return { ...sevSnpClauses(result.result, online), ...shared };
  }

  const { azure, ...snp } = result.result;
  return {
    ...sevSnpClauses(snp as SevSnpVerificationResult, online),
    azureCompliant: inputs.online ? azure.maa?.azureCompliant === true : 'not-evaluated',
    debugDisabled: azure.debugAllowed === false && snp.securityFields?.debugAllowed === false,
    ...shared,
  };
}

function sevSnpClauses(result: SevSnpVerificationResult, online: (value: boolean) => ClauseResult): RootPolicyReport {
  return {
    attestationReportIntegrity: result.attestationReportIntegrity === true,
    certChainRevocation: online(result.certChainRevocationStatusOk === true),
    debugDisabled: result.securityFields?.debugAllowed === false,
  };
}

/**
 * The launch measurement and whether Super Protocol's registry vouches for it.
 *
 * For an Azure confidential VM the verifier has already derived it from the VM configuration
 * and PCR4/PCR9; for a bare TDX guest the WASM module computes it; for a bare SEV-SNP guest it
 * needs the VM descriptor and the OVMF firmware, which is network work.
 */
async function readMeasurement(
  verifier: Awaited<ReturnType<typeof createAttestationVerifier>>,
  evidence: Uint8Array,
  result: TeeEvidenceVerificationResult,
  online: boolean,
): Promise<{ mrEnclave?: string; trusted: ClauseResult }> {
  if (!online) return { trusted: 'not-evaluated' };

  try {
    if (isAzureTdx(result) || isAzureSevSnp(result)) {
      const mrEnclave = result.result.azure.mrEnclave;
      return { mrEnclave: hex(mrEnclave), trusted: await registryVouchesFor(mrEnclave, result.evidenceType) };
    }
    if (isTdx(result)) {
      const computed = await verifier.calculateMrEnclave(evidence);
      return {
        mrEnclave: hex(computed.mrEnclave),
        trusted: await registryVouchesFor(computed.mrEnclave, result.evidenceType),
      };
    }
    const report = TeeEvidence.decode(evidence).amdSevSnpQemu?.snpReport;
    if (!report) return { trusted: false };
    const mrEnclave = await calculateSnpSingleCoreMrEnclave(report);
    return { mrEnclave: hex(mrEnclave), trusted: await registryVouchesFor(mrEnclave, result.evidenceType) };
  } catch {
    // A measurement that cannot be derived is not a measurement the registry vouches for.
    return { trusted: false };
  }
}

async function registryVouchesFor(mrEnclave: Uint8Array, evidenceType: TeeEvidenceType): Promise<boolean> {
  try {
    await verifyMrEnclaveSignature(mrEnclave, evidenceType);
    return true;
  } catch {
    return false;
  }
}

/** A TCB status is acceptable as long as it is known and not Critical (Ok or Warning pass). */
function tcbSeverityAcceptable(status: TdxTcbStatus | undefined): boolean {
  return status !== undefined && describeTdxTcbStatus(status).severity !== TdxTcbStatusSeverity.Critical;
}

function isTdx(result: TeeEvidenceVerificationResult): result is TdxEvidenceVerificationResult {
  return (
    result.evidenceType === TeeEvidenceType.TEE_EVIDENCE_TYPE_INTEL_TDX_QEMU ||
    result.evidenceType === TeeEvidenceType.TEE_EVIDENCE_TYPE_INTEL_TDX_GCP
  );
}

function isAzureTdx(result: TeeEvidenceVerificationResult): result is AzureTdxEvidenceVerificationResult {
  return result.evidenceType === TeeEvidenceType.TEE_EVIDENCE_TYPE_INTEL_TDX_AZURE;
}

function isSevSnp(result: TeeEvidenceVerificationResult): result is SevSnpEvidenceVerificationResult {
  return result.evidenceType === TeeEvidenceType.TEE_EVIDENCE_TYPE_AMD_SEV_SNP_QEMU;
}

function isAzureSevSnp(result: TeeEvidenceVerificationResult): result is AzureSevSnpEvidenceVerificationResult {
  return result.evidenceType === TeeEvidenceType.TEE_EVIDENCE_TYPE_AMD_SEV_SNP_AZURE;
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
