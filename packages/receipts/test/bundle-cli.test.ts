import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { SPAN } from '../src/attributes.js'
import { runBundleCli } from '../src/cli.js'
import { startSession } from './helpers/session.js'

function capture() {
  const out: string[] = []
  const err: string[] = []
  return { out, err, io: { out: (t: string) => out.push(t), err: (t: string) => err.push(t) } }
}

describe('cohort-receipts export', () => {
  it('writes the bundle of a session directory', async () => {
    const { recorder, root } = await startSession('session-cli')
    recorder.tracer.startSpan(SPAN.handshakeOutcome).end()
    await recorder.flush()
    await recorder.store.close()

    const sink = capture()
    const code = await runBundleCli(
      [
        'export',
        '--session',
        join(root, 'session-cli'),
        '--node',
        'clinic',
        '--participants',
        'clinic,lab-a',
      ],
      sink.io,
    )
    expect(code).toBe(0)
    expect(sink.out.join('')).toContain('1 span(s)')

    const manifest = JSON.parse(
      await readFile(join(root, 'session-cli', 'bundle', 'manifest.json'), 'utf8'),
    )
    expect(manifest.sessionId).toBe('session-cli')
    expect(manifest.participants).toEqual(['clinic', 'lab-a'])
    expect(Object.keys(manifest.files)).toContain('spans/clinic.otlp.json')
    expect(Object.keys(manifest.files)).toContain('signatures/clinic.jsonl')
  })

  it('takes the node name from the session directory when none is given', async () => {
    const { recorder, root } = await startSession('clinic')
    recorder.tracer.startSpan(SPAN.policyLoaded).end()
    await recorder.flush()
    await recorder.store.close()

    const sink = capture()
    expect(await runBundleCli(['export', '--session', join(root, 'clinic')], sink.io)).toBe(0)
    const manifest = JSON.parse(
      await readFile(join(root, 'clinic', 'bundle', 'manifest.json'), 'utf8'),
    )
    expect(manifest.participants).toEqual(['clinic'])
  })

  it('prints usage and fails when it is given no session', async () => {
    const sink = capture()
    expect(await runBundleCli(['export'], sink.io)).toBe(2)
    expect(sink.err.join('')).toContain('--session')
  })

  it('prints usage on --help without failing', async () => {
    const sink = capture()
    expect(await runBundleCli(['--help'], sink.io)).toBe(0)
  })

  it('fails on an unknown command', async () => {
    const sink = capture()
    expect(await runBundleCli(['verify'], sink.io)).toBe(2)
  })
})
