import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { guardrailsConfigHash, guardrailsConfigNames } from '@cohort-agent/peer-attestation';
import { afterEach, describe, expect, it } from 'vitest';

import { RecordingBundle } from '../../testing/recording-bundle.js';
import { GuardrailsService, readGuardrailsConfig, verdictOf } from '../model/guardrails.service.js';
import { ModelUnavailableError } from '../model/model.port.js';
import { clinicConfig } from './clinic-config.js';

const VERSION = '0.25.0';

const directories: string[] = [];
const servers: Server[] = [];

afterEach(async () => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
  for (const server of servers.splice(0)) await new Promise<void>((resolve) => server.close(() => resolve()));
});

/**
 * The sidecar, as the node's start-up meets it: one route, answering the library
 * version the container runs (`apps/guardrails/.../main.py`, `VERSION_PATH`).
 *
 * A real loopback server rather than a stubbed `fetch`, because what is under test
 * is the node asking a container a question and waiting for it — and a stub that
 * answered instantly would test neither the waiting nor the URL.
 */
async function sidecarReporting(version: string | null): Promise<string> {
  const server = createServer((request, response) => {
    if (version === null || request.url !== '/internal/version') {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ library: 'nemoguardrails', version }));
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

/** A rails configuration on disk, as the pack's Secret mounts one. */
function mounted(files: Readonly<Record<string, string>> = { 'config.yml': 'passthrough: true\n' }): string {
  const directory = mkdtempSync(join(tmpdir(), 'cohort-guardrails-'));
  directories.push(directory);
  for (const [name, contents] of Object.entries(files)) writeFileSync(join(directory, name), contents, 'utf8');
  return directory;
}

async function hashOf(directory: string): Promise<string> {
  return (await guardrailsConfigHash(readGuardrailsConfig(directory))).hash;
}

/** The sidecar's answer, in the shape NeMo Guardrails' server returns one. */
function answer(
  content: string,
  rails: readonly { type: string; name: string; stop: boolean }[] = [],
): Record<string, unknown> {
  return {
    id: 'chatcmpl-fixture',
    object: 'chat.completion',
    choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content } }],
    guardrails: { config_id: 'guardrails', log: { activated_rails: rails } },
  };
}

describe('the hash the officer signs over a rails configuration', () => {
  /**
   * The mechanism of SUP-1298, in the other direction. A Secret volume is a
   * directory of symlinks beside a timestamped data directory, and a hash over
   * "everything in the directory" that counted those would never match the hash
   * computed from a repository.
   */
  it('ignores the bookkeeping a Secret volume lays beside the keys', () => {
    expect(guardrailsConfigNames(['config.yml', '..data', '..2026_12_31_09_27_32.123', 'rails.co'])).toEqual([
      'config.yml',
      'rails.co',
    ]);
  });

  /**
   * Not a filter by extension, deliberately: NeMo Guardrails loads a `config.py`
   * of custom actions out of the configuration directory, so a hash that named
   * `.yml` and `.co` would leave executable code out of what the officer signed
   * and in what the sidecar runs.
   */
  it('covers every file in the directory, a config.py included', async () => {
    const withCode = mounted({ 'config.yml': 'passthrough: true\n', 'config.py': '# nothing\n' });
    const withoutCode = mounted({ 'config.yml': 'passthrough: true\n' });
    expect(await hashOf(withCode)).not.toBe(await hashOf(withoutCode));
  });

  it('is the same hash for the same files whatever order they are read in', async () => {
    const files = { 'config.yml': 'passthrough: true\n', 'rails.co': 'flow x\n' };
    const first = await guardrailsConfigHash([
      { path: 'config.yml', bytes: new TextEncoder().encode(files['config.yml']) },
      { path: 'rails.co', bytes: new TextEncoder().encode(files['rails.co']) },
    ]);
    const second = await guardrailsConfigHash([
      { path: 'rails.co', bytes: new TextEncoder().encode(files['rails.co']) },
      { path: 'config.yml', bytes: new TextEncoder().encode(files['config.yml']) },
    ]);
    expect(first.hash).toBe(second.hash);
    expect(first.files.map((file) => file.path)).toEqual(['config.yml', 'rails.co']);
  });

  it('changes when one byte of one file changes', async () => {
    const before = await hashOf(mounted({ 'config.yml': 'passthrough: true\n' }));
    const after = await hashOf(mounted({ 'config.yml': 'passthrough: false\n' }));
    expect(before).not.toBe(after);
  });
});

describe('the node refuses to start on rails it cannot vouch for', () => {
  const start = async (options: {
    directory: string | null;
    signed: { version: string; configHash: string } | undefined;
    /** What the sidecar reports; the signed version where a case does not care. */
    reports?: string | null;
    startTimeoutMs?: number;
  }): Promise<GuardrailsService> => {
    const reports = options.reports === undefined ? (options.signed?.version ?? VERSION) : options.reports;
    const url = await sidecarReporting(reports);
    const service = new GuardrailsService(
      clinicConfig({
        model: {
          basePath: '/v1',
          name: 'qwen/qwen3-coder-next',
          sampling: { temperature: 0, topP: 1, seed: 1248, maxOutputTokens: 2048 },
          ...(options.signed === undefined ? {} : { guardrails: options.signed }),
        },
        guardrails:
          options.directory === null
            ? null
            : { directory: options.directory, url, startTimeoutMs: options.startTimeoutMs ?? 2_000 },
      }),
      new RecordingBundle().asRecorders,
    );
    await service.onModuleInit();
    return service;
  };

  it('starts when the mounted configuration hashes to the value the officer signed', async () => {
    const directory = mounted();
    const service = await start({ directory, signed: { version: VERSION, configHash: await hashOf(directory) } });
    expect(service.enabled).toBe(true);
    expect(service.facts).toEqual({ version: VERSION, configHash: await hashOf(directory), lastOutcome: null });
  });

  it('refuses a configuration that does not hash to the signed value', async () => {
    const directory = mounted({ 'config.yml': 'passthrough: true\n' });
    const signed = { version: VERSION, configHash: await hashOf(mounted({ 'config.yml': 'passthrough: false\n' })) };
    await expect(start({ directory, signed })).rejects.toThrow(/a node does not run rails nobody approved/);
  });

  /**
   * A pack that signs rails and a Pod with no sidecar disagree, and the node is
   * the half of the Pod that is allowed to say so (`guardrails.enabled` in the
   * chart is what puts the sidecar there).
   */
  it('refuses when the pack signs rails and nothing mounted them', async () => {
    await expect(
      start({ directory: null, signed: { version: VERSION, configHash: `sha256/${'a'.repeat(43)}` } }),
    ).rejects.toThrow(/names no directory it was mounted at/);
  });

  /**
   * The honesty rule of SUP-1388: a deployment with no rails says so rather than
   * being given some. Nothing claims rails ran, so no chip and no standards-table
   * row appear.
   */
  it('runs without rails, and reports none, when the pack signs none', async () => {
    const service = await start({ directory: mounted(), signed: undefined });
    expect(service.enabled).toBe(false);
    expect(service.facts).toBeNull();
  });

  it('refuses a mount with no file in it', () => {
    expect(() => readGuardrailsConfig(mounted({}))).toThrow(/holds no file/);
  });

  /**
   * The gap ADR-010 §8a left open and SUP-1384 closes: the version in every
   * `agent.model.call` receipt used to be the one the pack declared, so a pack left
   * naming an older release recorded a version the image does not run. The node now
   * asks the container.
   */
  it('refuses when the sidecar runs a library version the pack does not name', async () => {
    const directory = mounted();
    const signed = { version: '0.24.0', configHash: await hashOf(directory) };
    await expect(start({ directory, signed, reports: VERSION })).rejects.toThrow(
      /runs NeMo Guardrails 0\.25\.0, and the officer signed 0\.24\.0/,
    );
  });

  /**
   * A pack that signs rails admits no model call that skipped them, so a sidecar
   * that never answers is not a state to come up in. The node waits the start-up
   * window out first — the two containers come up together (Q22).
   */
  it('refuses when the sidecar never says which version it runs', async () => {
    const directory = mounted();
    const signed = { version: VERSION, configHash: await hashOf(directory) };
    await expect(start({ directory, signed, reports: null, startTimeoutMs: 1_000 })).rejects.toThrow(
      /did not report its library version within 1000 ms/,
    );
  });

  /** A pack that signs no rails asks the sidecar nothing: there is no version to hold it to. */
  it('asks no version where the pack signs no rails', async () => {
    const url = await sidecarReporting(null);
    const service = new GuardrailsService(
      clinicConfig({
        model: {
          basePath: '/v1',
          name: 'qwen/qwen3-coder-next',
          sampling: { temperature: 0, topP: 1, seed: 1248, maxOutputTokens: 2048 },
        },
        guardrails: { directory: mounted(), url, startTimeoutMs: 1_000 },
      }),
      new RecordingBundle().asRecorders,
    );
    await service.onModuleInit();
    expect(service.facts).toBeNull();
  });
});

describe('what the node reads out of the sidecar’s answer', () => {
  it('is `passed` when the rails ran and the answer is what the Router produced', () => {
    const verdict = verdictOf(
      answer('{"findings":[]}', [
        { type: 'input', name: 'regex check input', stop: false },
        { type: 'generation', name: 'generate user intent', stop: false },
        { type: 'output', name: 'regex check output', stop: false },
      ]),
      ['{"findings":[]}'],
      true,
    );
    expect(verdict).toEqual({
      outcome: 'passed',
      inputRails: ['regex check input'],
      outputRails: ['regex check output'],
      text: '{"findings":[]}',
    });
  });

  /**
   * The one the storyboard is about: a rail stopped the generation, the sidecar
   * answered 200 with its refusal sentence, and the node must not file that
   * sentence as a completion.
   */
  it('is `blocked` when a rail stopped the generation', () => {
    const verdict = verdictOf(
      answer("I'm sorry, I can't respond to that.", [{ type: 'input', name: 'regex check input', stop: true }]),
      [],
      false,
    );
    expect(verdict.outcome).toBe('blocked');
    expect(verdict.inputRails).toEqual(['regex check input']);
    // Never the refusal sentence: a blocked model step returned no completion.
    expect(verdict.text).toBeNull();
  });

  /** An answer the model never produced is not a completion, stop flag or not. */
  it('is `blocked` when the rails answered without reaching the model', () => {
    expect(verdictOf(answer('a predefined answer', []), [], false).outcome).toBe('blocked');
  });

  it('is `altered` when the answer is not the text the Router produced', () => {
    const verdict = verdictOf(
      answer('[redacted]', [{ type: 'output', name: 'regex check output', stop: false }]),
      ['{"findings":[{"noteId":"n-1"}]}'],
      true,
    );
    expect(verdict.outcome).toBe('altered');
    expect(verdict.text).toBe('[redacted]');
  });

  /**
   * The other half of `altered`, and the one a configuration change could reach
   * without anybody noticing: the rails asked the model something other than what
   * the node built — a configuration without `passthrough`, or an input rail that
   * edits rather than stops. The answer then comes back intact and would read as
   * `passed` with a prompt hash the agent never asked for, so the outcome has to
   * come from what the node saw on *both* sides (CTO pre-review of SUP-1394).
   */
  it('is `altered` when the model was asked something other than what the node built', () => {
    const verdict = verdictOf(
      answer('{"findings":[]}', [
        { type: 'input', name: 'regex check input', stop: false },
        { type: 'output', name: 'regex check output', stop: false },
      ]),
      ['{"findings":[]}'],
      false,
    );
    expect(verdict.outcome).toBe('altered');
    // The completion is still the one that came back: what changed is the question.
    expect(verdict.text).toBe('{"findings":[]}');
  });

  /**
   * Without the log, a refusal and a completion are the same HTTP 200 with the
   * same shape. A node that guessed would file one as the other, so it refuses
   * the answer — which reaches the agent as an errored model step, never as a
   * conclusion (ADR-010 §8.1).
   */
  it('refuses an answer that carries no rails log', () => {
    expect(() => verdictOf({ choices: [{ message: { content: 'x' } }] }, ['x'], true)).toThrow(ModelUnavailableError);
    expect(() => verdictOf({ choices: [{ message: { content: 'x' } }] }, ['x'], true)).toThrow(/without the rails log/);
  });

  /**
   * The library's log carries each rail's executed actions, their parameters and
   * their return values — in this application, the note text the rail looked at.
   * The node reads three fields per rail and rebuilds the verdict from them, so
   * nothing else can reach a published receipt.
   */
  it('reads nothing but the type, the name and the stop flag of a rail', () => {
    const verdict = verdictOf(
      {
        choices: [{ message: { content: 'ok' } }],
        guardrails: {
          log: {
            activated_rails: [
              {
                type: 'input',
                name: 'regex check input',
                stop: false,
                decisions: ['execute detect_regex_pattern'],
                executed_actions: [{ return_value: { metadata: { text: 'note 1: patient on metformin' } } }],
              },
            ],
          },
        },
      },
      ['ok'],
      true,
    );
    expect(JSON.stringify(verdict)).not.toContain('metformin');
    expect(verdict.inputRails).toEqual(['regex check input']);
  });
});
