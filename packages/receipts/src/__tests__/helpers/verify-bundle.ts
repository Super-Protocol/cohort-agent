import { readdir, readFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { RESOURCE_ATTRIBUTES, SPAN } from '../../attributes.js';
import { type BundleManifest, MANIFEST_FILE } from '../../bundle.js';
import { type IdentityDocument, verifyIdentityDocument } from '../../identity.js';
import { jcs, sha256Hex } from '../../jcs.js';
import { verifyDetached } from '../../jws.js';
import { importPublicKey } from '../../keys.js';
import { fromOtlpRequest, type ReceiptPayload } from '../../otlp.js';

/**
 * A throwaway verifier, as the issue's acceptance criterion asks for: enough of ADR-006's `verify`
 * steps to prove a bundle exported here is checkable by something that was not the writer. The
 * public `verify` CLI is stage 4 (SUP-1250); the steps that need evidence bundles, Cedar replay
 * and passport chains are not attempted here.
 */
export interface VerifyReport {
  ok: boolean;
  lines: string[];
  failures: string[];
}

const encoder = new TextEncoder();

export function attributeOf(span: unknown, key: string): string | undefined {
  const attributes = (span as { attributes?: Array<{ key: string; value: Record<string, unknown> }> }).attributes;
  const found = attributes?.find((attribute) => attribute.key === key);
  if (!found) return undefined;
  const value = found.value;
  if (typeof value.stringValue === 'string') return value.stringValue;
  if (typeof value.intValue === 'string' || typeof value.intValue === 'number') {
    return String(value.intValue);
  }
  if (typeof value.boolValue === 'boolean') return String(value.boolValue);
  return undefined;
}

function resourceAttribute(payload: ReceiptPayload, key: string): string | undefined {
  return attributeOf(payload.resource, key);
}

function spanName(payload: ReceiptPayload): string {
  return (payload.span as { name?: string }).name ?? '';
}

export async function verifyBundle(bundleDir: string, node: string): Promise<VerifyReport> {
  const lines: string[] = [];
  const failures: string[] = [];
  const fail = (message: string): void => {
    failures.push(message);
    lines.push(`FAILED  ${message}`);
  };
  const pass = (message: string): void => {
    lines.push(`ok      ${message}`);
  };

  const manifest = JSON.parse(await readFile(join(bundleDir, MANIFEST_FILE), 'utf8')) as BundleManifest;

  // Step 1: the manifest covers every file, with the hash the file has now.
  const onDisk = new Set<string>();
  const walk = async (dir: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(path);
        continue;
      }
      const key = relative(bundleDir, path).split(sep).join('/');
      if (key === MANIFEST_FILE) continue;
      onDisk.add(key);
      const expected = manifest.files[key];
      if (!expected) fail(`${key} is in the bundle but not in the manifest`);
      else if (expected !== sha256Hex(await readFile(path))) fail(`${key} does not match its hash`);
    }
  };
  await walk(bundleDir);
  for (const key of Object.keys(manifest.files)) {
    if (!onDisk.has(key)) fail(`${key} is in the manifest but not in the bundle`);
  }
  if (failures.length === 0) pass(`manifest covers ${Object.keys(manifest.files).length} file(s)`);

  // Step 3: identity.json verifies with the receipt key it lists.
  const identity = JSON.parse(await readFile(join(bundleDir, 'identity', `${node}.json`), 'utf8')) as IdentityDocument;
  const identityCheck = await verifyIdentityDocument(identity);
  if (!identityCheck.ok) fail(`identity.json: ${identityCheck.reason}`);
  else pass(`identity.json signed by receipt key ${identityCheck.receiptKid}`);

  const receiptKey = await importPublicKey(identity.keys.receipt);

  // Step 4: every span signature verifies over {resource, scope, span}.
  const payloads = fromOtlpRequest(JSON.parse(await readFile(join(bundleDir, 'spans', `${node}.otlp.json`), 'utf8')));
  const signatures = new Map<string, string>();
  const signatureFile = await readFile(join(bundleDir, 'signatures', `${node}.jsonl`), 'utf8');
  for (const line of signatureFile.split('\n').filter((entry) => entry.length > 0)) {
    const parsed = JSON.parse(line) as { spanId: string; jws: string };
    signatures.set(parsed.spanId, parsed.jws);
  }

  for (const payload of payloads) {
    const spanId = (payload.span as { spanId?: string }).spanId ?? '(no span id)';
    const jws = signatures.get(spanId);
    if (!jws) {
      fail(`span ${spanId} (${spanName(payload)}) has no signature`);
      continue;
    }
    const verified = await verifyDetached(jws, encoder.encode(jcs(payload)), receiptKey);
    if (!verified.ok) fail(`span ${spanId} (${spanName(payload)}): ${verified.reason}`);
    if (verified.ok && verified.kid !== identity.keys.receipt.kid) {
      fail(`span ${spanId} was signed by a key identity.json does not list`);
    }
  }
  if (payloads.length !== signatures.size) {
    fail(`${payloads.length} span(s) against ${signatures.size} signature(s)`);
  }
  if (failures.length === 0) pass(`${payloads.length} span signature(s) verify`);

  // The evidence binding: every receipt names the deployment identity.json names.
  for (const payload of payloads) {
    if (resourceAttribute(payload, RESOURCE_ATTRIBUTES.evidenceDigest) !== identity.evidenceDigest) {
      fail('a receipt names another evidence digest than identity.json');
      break;
    }
    if (resourceAttribute(payload, RESOURCE_ATTRIBUTES.evidenceHost) !== identity.hostname) {
      fail('a receipt names another evidence host than identity.json');
      break;
    }
  }
  if (failures.length === 0) {
    pass(`receipts bound to evidence ${identity.evidenceDigest} on ${identity.hostname}`);
  }

  // Step 7: every egress.message hash names a stored message.
  for (const payload of payloads) {
    if (spanName(payload) !== SPAN.egressMessage) continue;
    const hash = attributeOf(payload.span, 'message.hash');
    if (!hash) continue;
    let stored: string;
    try {
      stored = await readFile(join(bundleDir, 'messages', `${hash}.json`), 'utf8');
    } catch {
      fail(`egress.message ${hash} has no stored message`);
      continue;
    }
    if (sha256Hex(jcs(JSON.parse(stored))) !== hash) {
      fail(`stored message ${hash} does not hash to its receipt`);
    }
  }
  if (failures.length === 0) pass('every egress.message names a stored message');

  lines.push(failures.length === 0 ? 'VERIFIED' : 'FAILED');
  return { ok: failures.length === 0, lines, failures };
}
