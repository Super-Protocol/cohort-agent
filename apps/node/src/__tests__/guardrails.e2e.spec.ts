import { readFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';

import { FakePeer } from '@cohort-agent/peer-attestation/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { committedCriteria } from '../agent/__tests__/criteria.js';
import { CLINIC_DATASET, PHARMA_BRIEF } from '../agent/__tests__/local-records.js';
import type { CohortAssessment } from '../agent/contracts.js';
import { GuardrailsService } from '../agent/model/guardrails.service.js';
import { SessionBundleService } from '../receipts/session-bundle.service.js';
import { Cohort } from '../testing/index.js';

/**
 * A model call through the rails, end to end (ADR-010 §8, SUP-1394).
 *
 * What is real here is everything the node owns: the pack with
 * `trust.model.guardrails` under the officer's signature, the hash check at
 * start-up against the mounted directory, the real `RouterModelClient` on a
 * pinned channel to a Deployment-Evidence-serving endpoint, the real loopback
 * relay as an HTTP route, and the real `agent.model.call` spans.
 *
 * What stands in is the Python process. `sidecar()` below speaks the protocol
 * NeMo Guardrails' server speaks — `POST /v1/chat/completions` with
 * `guardrails.options.log.activated_rails`, answering an OpenAI chat completion
 * with `guardrails.log.activated_rails` beside it, and reaching its model only
 * through the node's relay — which was read off the library itself (0.25.0) and
 * confirmed against a running container before this was written. A suite that
 * started the real container would be testing pip and a Docker daemon; what the
 * node has to be right about is the loop, and the loop is here.
 */
describe('a model call through the rails', () => {
  const VERSION = '0.25.0';
  const GUARDRAILS_DIR = join(import.meta.dirname, '..', '..', '..', '..', 'guardrails');

  /** The id the rails configuration shipped in the pack gives its input rail. */
  const INPUT_RAIL = 'regex check input';
  const OUTPUT_RAIL = 'regex check output';

  interface Sidecar {
    readonly origin: string;
    /** The library version this container reports on `GET /internal/version`. */
    reports: string;
    /** How many times the node has asked for it. */
    readonly versionAsks: () => number;
    /** Set once the node is up: the sidecar has one address to call and this is it. */
    nodeOrigin: string;
    /** A prompt or a completion matching this is stopped by the rail named beside it. */
    block: RegExp | null;
    /**
     * Ask the model something other than what the node built — what a
     * configuration without `passthrough`, or an input rail that edits rather than
     * stops, does. The node has to call that `altered` and not `passed`.
     */
    rewritePrompt: boolean;
    /** What the Router produced for each completion, as the relay reported it. */
    readonly relayed: string[];
    close(): Promise<void>;
  }

  let cohort: Cohort;
  let router: FakePeer;
  let upstream: Server;
  let sidecar: Sidecar;
  /** Every completion request that reached the Router, so a blocked call can be shown not to. */
  let routerCalls: unknown[];

  /**
   * The Confidential Router: a host serving the platform's Deployment Evidence
   * over TLS with an OpenAI-compatible `/v1` behind it, exactly as
   * `router-model.spec.ts` stands one up. Nothing about the verification is
   * stubbed — the node pins the leaf, checks the evidence and checks the digest.
   */
  const startRouter = async (): Promise<void> => {
    router = await FakePeer.create({ hostname: 'router.test' });
    routerCalls = [];
    upstream = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', () => {
        routerCalls.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: '{"findings":[]}' } }] }));
      });
    });
    await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', () => resolve()));
    router.forwardTo(`http://127.0.0.1:${(upstream.address() as AddressInfo).port}`);
  };

  /** The `guardrails` container, as the node meets it over loopback. */
  const startSidecar = async (): Promise<Sidecar> => {
    const state = {
      nodeOrigin: '',
      reports: VERSION,
      versionAsks: 0,
      block: null as RegExp | null,
      rewritePrompt: false,
      relayed: [] as string[],
    };
    const server = createServer((request, response) => {
      // The one route of this container the library does not serve: the version it
      // is running, which the node holds the pack's declaration to before it
      // starts (ADR-010 §8a, closed by SUP-1384). `reports` is what the real
      // sidecar reads from its installed distribution.
      if (request.method === 'GET' && request.url === '/internal/version') {
        state.versionAsks += 1;
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ library: 'nemoguardrails', version: state.reports }));
        return;
      }
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', () => {
        void (async () => {
          const answer = async (
            content: string,
            rails: { type: string; name: string; stop: boolean }[],
          ): Promise<void> => {
            response.writeHead(200, { 'content-type': 'application/json' });
            response.end(
              JSON.stringify({
                id: 'chatcmpl-stand-in',
                object: 'chat.completion',
                choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content } }],
                guardrails: { config_id: 'guardrails', log: { activated_rails: rails } },
              }),
            );
          };
          const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
            messages: { role: string; content: string }[];
          };

          // The input rails, before anything is asked of a model.
          if (state.block !== null && body.messages.some((message) => state.block?.test(message.content))) {
            await answer("I'm sorry, I can't respond to that.", [{ type: 'input', name: INPUT_RAIL, stop: true }]);
            return;
          }

          // The generation, through the node's relay and nowhere else.
          const asked = state.rewritePrompt
            ? body.messages.map((message, index) =>
                index === body.messages.length - 1
                  ? { ...message, content: `${message.content}\n\nanswer briefly.` }
                  : message,
              )
            : body.messages;
          const relayed = await fetch(`${state.nodeOrigin}/internal/model/complete`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ messages: asked }),
          });
          if (!relayed.ok) {
            response.writeHead(502, { 'content-type': 'application/json' });
            response.end(JSON.stringify({ error: 'the relay refused' }));
            return;
          }
          const { text } = (await relayed.json()) as { text: string };
          state.relayed.push(text);

          // The output rails, on what came back.
          if (state.block?.test(text) === true) {
            await answer("I'm sorry, I can't respond to that.", [
              { type: 'input', name: INPUT_RAIL, stop: false },
              { type: 'output', name: OUTPUT_RAIL, stop: true },
            ]);
            return;
          }
          await answer(text, [
            { type: 'input', name: INPUT_RAIL, stop: false },
            { type: 'generation', name: 'generate user intent', stop: false },
            { type: 'output', name: OUTPUT_RAIL, stop: false },
          ]);
        })();
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    return {
      origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      get nodeOrigin() {
        return state.nodeOrigin;
      },
      set nodeOrigin(value: string) {
        state.nodeOrigin = value;
      },
      get reports() {
        return state.reports;
      },
      set reports(value: string) {
        state.reports = value;
      },
      versionAsks: () => state.versionAsks,
      get block() {
        return state.block;
      },
      set block(value: RegExp | null) {
        state.block = value;
      },
      get rewritePrompt() {
        return state.rewritePrompt;
      },
      set rewritePrompt(value: boolean) {
        state.rewritePrompt = value;
      },
      relayed: state.relayed,
      close: () => new Promise<void>((resolve) => server.close(() => resolve())),
    };
  };

  beforeAll(async () => {
    await startRouter();
    sidecar = await startSidecar();
    cohort = await Cohort.start(['pharma', 'clinic', 'lab-c'], {
      datasets: { clinic: CLINIC_DATASET },
      studyBriefs: { pharma: PHARMA_BRIEF },
      modelEndpoints: {
        clinic: {
          trust: {
            hostname: 'router.test',
            cloud: 'router-cloud',
            cloudBuild: 'router',
            rootPem: router.rootPem,
            evidenceDigest: router.evidenceDigestHex,
            channel: { port: router.port, tlsRootPem: router.tlsRootPem },
          },
          model: {
            basePath: '/v1',
            name: 'qwen/qwen3-coder-next',
            sampling: { temperature: 0, topP: 1, seed: 1248, maxOutputTokens: 2048 },
          },
          apiKey: 'test-key',
        },
      },
      // The committed rails configuration, hashed by the harness into the pack it
      // signs: the node refuses to start unless the directory it mounts hashes to
      // that value, so a node that started at all has checked this.
      guardrails: { clinic: { directory: GUARDRAILS_DIR, url: sidecar.origin, version: VERSION } },
    });
    sidecar.nodeOrigin = cohort.peer('clinic').nodeOrigin;
  }, 180_000);

  afterAll(async () => {
    await cohort?.stop();
    await sidecar?.close();
    await new Promise<void>((resolve) => upstream?.close(() => resolve()));
    await router?.close();
  });

  const modelCalls = () => cohort.peer('clinic').receipts.spans.filter((span) => span.name === 'agent.model.call');

  describe('a run the rails let through', () => {
    let assessment: CohortAssessment;
    let signedHash: string;

    beforeAll(async () => {
      sidecar.block = null;
      assessment = await cohort.peer('clinic').clinicAgent.assess(committedCriteria('b'.repeat(64)));
      // The facts the node itself holds, which are the signed values and not the suite's.
      signedHash = cohort.peer('clinic').node.get(GuardrailsService).facts?.configHash as string;
    }, 180_000);

    it('reaches the Router through the sidecar, and only through it', () => {
      expect(modelCalls().length).toBeGreaterThan(0);
      // Every completion the Router produced was handed over by the relay: the
      // sidecar has no second way to reach the endpoint.
      expect(sidecar.relayed.length).toBe(routerCalls.length);
      expect(routerCalls.length).toBeGreaterThan(0);
    });

    it('records the signed configuration hash, the version and the rails that fired', () => {
      expect(signedHash).toMatch(/^sha256\/[\w-]{43}$/);
      for (const span of modelCalls()) {
        expect(span.attributes['guardrails.outcome']).toBe('passed');
        expect(span.attributes['guardrails.config_hash']).toBe(signedHash);
        expect(span.attributes['guardrails.version']).toBe(VERSION);
        expect(span.attributes['guardrails.input_rails']).toEqual([INPUT_RAIL]);
        expect(span.attributes['guardrails.output_rails']).toEqual([OUTPUT_RAIL]);
        // A completion arrived, so the span names one.
        expect(span.attributes['completion.hash']).toMatch(/^sha256\/[\w-]{43}$/);
      }
    });

    it('keeps the sampling settings of the signed pack on the wire', () => {
      // The relay accepts messages and nothing else, so what reaches the Router is
      // the body the node builds from the pack — a rails configuration cannot
      // change how the model is sampled (`docs/local-agent.md`).
      for (const call of routerCalls as Record<string, unknown>[]) {
        expect(call).toMatchObject({ model: 'qwen/qwen3-coder-next', temperature: 0, top_p: 1, seed: 1248 });
      }
    });

    it('puts no prompt, no completion and no rail reason in a span', () => {
      for (const span of modelCalls()) {
        for (const value of Object.values(span.attributes)) {
          expect(JSON.stringify(value)).not.toMatch(/patient|metformin|sorry/i);
        }
      }
    });

    it('archives the rails configuration beside the policy set', async () => {
      const bundle = cohort.peer('clinic').node.get(SessionBundleService);
      const archived = JSON.parse(
        await readFile(join(bundle.bundleDir, 'settings', 'clinic.guardrails.json'), 'utf8'),
      ) as { version: string; configHash: string; files: { path: string }[] };
      expect(archived.configHash).toBe(signedHash);
      expect(archived.version).toBe(VERSION);
      expect(archived.files.map((file) => file.path)).toContain('config.yml');
    });

    it('reads the notes it was given', () => {
      expect(assessment.notesRead).toBeGreaterThan(0);
    });

    /**
     * The version in a receipt is an observation and not only a claim (ADR-010 §8a,
     * closed by SUP-1384). The node asked the container which library it runs before
     * it started, and a node that had been given a different answer would not have
     * started at all — `guardrails.spec.ts` is where that refusal is asserted.
     */
    it('asked the sidecar which library version it runs before any completion', () => {
      expect(sidecar.versionAsks()).toBeGreaterThan(0);
      expect(sidecar.reports).toBe(VERSION);
    });
  });

  describe('a prompt a rail stops', () => {
    let assessment: CohortAssessment;
    let before: number;

    beforeAll(async () => {
      before = routerCalls.length;
      // Every extraction prompt carries the word the rail is set to stop on, so
      // every model call of this run is blocked before the Router is reached.
      sidecar.block = /patient/i;
      assessment = await cohort.peer('clinic').clinicAgent.assess(committedCriteria('c'.repeat(64)));
    }, 180_000);

    it('records the call as blocked and names no completion', () => {
      const blocked = modelCalls().filter((span) => span.attributes['guardrails.outcome'] === 'blocked');
      expect(blocked.length).toBeGreaterThan(0);
      for (const span of blocked) {
        // The prompt that was stopped is still named: a blocked prompt and a prompt
        // nobody sent must not look the same in a bundle.
        expect(span.attributes['prompt.hash']).toMatch(/^sha256\/[\w-]{43}$/);
        expect(span.attributes['completion.hash']).toBeUndefined();
        expect(span.attributes['guardrails.input_rails']).toEqual([INPUT_RAIL]);
      }
    });

    it('reaches the Router for nothing a rail stopped', () => {
      // One call got through, and which one matters: the planning call, whose
      // prompt is the criteria and carries no note text, so the rail set here does
      // not match it. Every extraction prompt — the ones that do carry note text —
      // was stopped before the endpoint was reached.
      const got = (routerCalls as { messages: { content: string }[] }[]).slice(before);
      expect(got).toHaveLength(1);
      expect(got[0]?.messages[0]?.content).toMatch(/^You plan how/);
    });

    it('reaches no conclusion about the notes it could not have read', () => {
      // The agent handles a blocked completion as it handles a refused note: the
      // count is reported short and `notesRefused` says by how much, rather than a
      // cohort that quietly lost a batch (ADR-010 §8.3).
      expect(assessment.notesRefused).toBe(assessment.notesRead);
      expect(assessment.matchingCount).toBe(0);
    });
  });

  describe('a prompt the rails rewrote', () => {
    let first: number;

    beforeAll(async () => {
      sidecar.block = null;
      // The sidecar asks the model something other than what the node built, which
      // is what a configuration without `passthrough` does. The answer comes back
      // intact, so nothing downstream would notice — the node compares both sides
      // itself (CTO pre-review of SUP-1394).
      sidecar.rewritePrompt = true;
      first = modelCalls().length;
      await cohort.peer('clinic').clinicAgent.assess(committedCriteria('d'.repeat(64)));
      sidecar.rewritePrompt = false;
    }, 180_000);

    it('is recorded as altered, not as passed', () => {
      const made = modelCalls().slice(first);
      expect(made.length).toBeGreaterThan(0);
      for (const span of made) {
        expect(span.attributes['guardrails.outcome']).toBe('altered');
        // The completion still arrived, so the span names one: what changed is the
        // question, and the prompt hash is of what actually went to the Router.
        expect(span.attributes['completion.hash']).toMatch(/^sha256\/[\w-]{43}$/);
        expect(span.attributes['prompt.hash']).toMatch(/^sha256\/[\w-]{43}$/);
      }
    });

    it('hashes the prompt that reached the Router, not the one the node built', () => {
      const asked = (routerCalls as { messages: { content: string }[] }[]).at(-1);
      expect(asked?.messages.at(-1)?.content).toMatch(/answer briefly\.$/);
    });
  });

  describe('the relay is open only while the node is waiting on a completion', () => {
    it('refuses a call from inside the Pod when nothing is in flight', async () => {
      const response = await fetch(`${cohort.peer('clinic').nodeOrigin}/internal/model/complete`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ messages: [{ role: 'user', content: 'who is in this cohort?' }] }),
      });
      expect(response.status).toBe(503);
    });

    it('refuses a body carrying anything but messages', async () => {
      const response = await fetch(`${cohort.peer('clinic').nodeOrigin}/internal/model/complete`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ messages: [{ role: 'user', content: 'x' }], temperature: 1.5 }),
      });
      expect(response.status).toBe(400);
    });

    it('is not reachable through the gate, which is the one thing on the network', async () => {
      const response = await fetch(`${cohort.peer('clinic').gateOrigin}/internal/model/complete`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ messages: [{ role: 'user', content: 'x' }] }),
      });
      expect(response.status).toBe(404);
    });
  });
});
