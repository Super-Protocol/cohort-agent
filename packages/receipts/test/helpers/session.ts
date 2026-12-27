import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildIdentityDocument } from '../../src/identity.js'
import { generateNodeKey } from '../../src/keys.js'
import { createReceiptRecorder, type ReceiptRecorder } from '../../src/tracer.js'

export const NODE = 'clinic'
export const HOST = 'clinic.swarm.superprotocol.dev'
export const DIGEST = 'f'.repeat(64)
export const CLOUD_BUILD = 'build-523-release'

export interface Session {
  recorder: ReceiptRecorder
  root: string
}

/** A node as a session starts: keys generated inside the workload, identity.json published. */
export async function startSession(sessionId = 'session-1'): Promise<Session> {
  const root = await mkdtemp(join(tmpdir(), 'cohort-bundle-'))
  const recorder = await createReceiptRecorder({
    root,
    node: NODE,
    facts: {
      sessionId,
      spiffeId: `spiffe://${HOST}/cohort-agent/clinic/${DIGEST.slice(0, 12)}/instance-1`,
      evidenceDigest: DIGEST,
      cloudBuild: CLOUD_BUILD,
      evidenceHost: HOST,
    },
  })

  const identityKey = await generateNodeKey()
  const identity = await buildIdentityDocument({
    hostname: HOST,
    evidenceDigest: DIGEST,
    spiffeId: `spiffe://${HOST}/cohort-agent/clinic/${DIGEST.slice(0, 12)}`,
    instance: 'instance-1',
    identityKey,
    receiptKey: recorder.receiptKey,
  })
  await recorder.store.putArtifact(
    join('identity', `${NODE}.json`),
    `${JSON.stringify(identity, null, 2)}\n`,
  )
  return { recorder, root }
}

export async function overwrite(path: string, contents: string): Promise<void> {
  await writeFile(path, contents, 'utf8')
}
