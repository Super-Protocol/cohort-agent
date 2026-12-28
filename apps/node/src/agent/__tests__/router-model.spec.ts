import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { PeerVerifier, type PinnedChannelOptions, TrustStore } from '@cohort-agent/peer-attestation';
import { buildPack, FakePeer, HARDWARE_BOUND, TOKEN_SIGNER } from '@cohort-agent/peer-attestation/testing';
import type { PackModel } from '@cohort-agent/schemas';
import { afterEach, describe, expect, it } from 'vitest';
import type { NodeConfig } from '../../config/node-config.js';
import { RecordingReceipts } from '../../testing/recording-receipts.js';
import { ModelUnavailableError } from '../model/model.port.js';
import { RouterModelClient } from '../model/router-model.client.js';
import { clinicConfig } from './clinic-config.js';

const CLOUD = 'azure-prod';
const CLOUD_BUILD = 'build395';

const MODEL: PackModel = {
  basePath: '/v1',
  name: 'qwen/qwen3-coder-next',
  apiKey: 'router-key-for-this-deployment',
  sampling: { temperature: 0, topP: 1, seed: 1248, maxOutputTokens: 2048 },
};

interface Stand {
  readonly endpoint: FakePeer;
  readonly client: RouterModelClient;
  readonly receipts: RecordingReceipts;
  /** The real verifier and config, for a test that puts a flaky channel in front of them. */
  readonly verifier: PeerVerifier;
  readonly config: NodeConfig;
  /** Every request the completions endpoint received, headers included. */
  readonly requests: Array<{ path: string; authorization?: string; body: unknown }>;
}

const open: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const close of open.splice(0)) await close();
});

/**
 * The Confidential Router as the node meets it: a host serving the platform's
 * Deployment Evidence over TLS, with an OpenAI-compatible `/v1` behind it.
 *
 * `TOKEN_SIGNER` by default, because that is what `azure-prod` presents today —
 * frozen production whose evidence signer is not hardware-bound (architecture
 * 5.3). The suite stands the real `PeerVerifier` and the real `PinnedChannel` up
 * against it; nothing about the verification is stubbed.
 */
async function stand(
  options: {
    signerChallenge?: typeof TOKEN_SIGNER;
    /** Approve a different digest than the one the endpoint attests to. */
    approveDigest?: string;
    /** Pin a root for a different cloud, so the endpoint's chain has no anchor. */
    pinRootForCloud?: string;
    completion?: unknown;
    status?: number;
  } = {},
): Promise<Stand> {
  const requests: Stand['requests'] = [];
  const endpoint = await FakePeer.create({
    hostname: 'api.router.superprotocol.com',
    signerChallenge: options.signerChallenge ?? TOKEN_SIGNER,
  });
  open.push(() => endpoint.close());

  const upstream = await completionsServer(requests, options.completion, options.status);
  open.push(() => new Promise<void>((resolve) => upstream.close(() => resolve())));
  endpoint.forwardTo(`http://127.0.0.1:${(upstream.address() as AddressInfo).port}`);

  const { pack, officer } = await buildPack({
    organization: 'clinic',
    roots: [{ cloud: options.pinRootForCloud ?? CLOUD, pem: endpoint.rootPem }],
    peers: [],
    approvedDigests: [
      {
        hostname: endpoint.hostname,
        cloudBuild: CLOUD_BUILD,
        listingVersion: 'router',
        digest: options.approveDigest ?? endpoint.evidenceDigestHex,
      },
    ],
    modelEndpoint: { hostname: endpoint.hostname, cloud: CLOUD, cloudBuild: CLOUD_BUILD },
  });
  const trust = await TrustStore.load(pack, { expectedOfficerKid: officer.kid });

  const channelOptions = (hostname: string): Partial<PinnedChannelOptions> =>
    hostname === endpoint.hostname
      ? { port: endpoint.port, tlsCa: [endpoint.tlsRootPem], connectAddress: '127.0.0.1' }
      : {};

  const receipts = new RecordingReceipts();
  const verifier = new PeerVerifier({ trust, receipts, channelOptions });
  open.push(() => verifier.close());

  const config = clinicConfig({ trust, model: MODEL });
  return {
    endpoint,
    receipts,
    requests,
    verifier,
    config,
    client: new RouterModelClient(config, verifier),
  };
}

async function completionsServer(requests: Stand['requests'], completion: unknown, status = 200): Promise<Server> {
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const body = chunks.length > 0 ? (JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown) : null;
      requests.push({
        path: request.url ?? '',
        ...(typeof request.headers.authorization === 'string' ? { authorization: request.headers.authorization } : {}),
        body,
      });
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(
        JSON.stringify(completion ?? { choices: [{ message: { role: 'assistant', content: '{"findings":[]}' } }] }),
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  return server;
}

describe('the Confidential Router as a model dependency', () => {
  it('verifies the endpoint and reports the waived signer binding', async () => {
    const { client, endpoint } = await stand();
    const facts = await client.endpoint();
    expect(facts).toEqual({
      host: endpoint.hostname,
      model: MODEL.name,
      evidenceDigest: endpoint.evidenceDigestHex,
      signerHardwareBound: false,
    });
  });

  it('sends the completion on the channel the verification pinned', async () => {
    const { client, requests } = await stand();
    const completion = await client.complete({ system: 'system', user: 'user' });

    expect(completion.text).toBe('{"findings":[]}');
    expect(requests).toHaveLength(1);
    expect(requests[0]?.path).toBe('/v1/chat/completions');
    // The key lives in the organization pack and nowhere else (architecture 1).
    expect(requests[0]?.authorization).toBe(`Bearer ${MODEL.apiKey}`);
  });

  /**
   * The determinism contract of SUP-1248, as what goes on the wire: the four
   * sampling settings come from the pack and are sent on every call, so "the same
   * criteria lead to the same decision" is a claim about a request a reviewer can
   * read (docs/local-agent.md).
   */
  it('sends the sampling settings the pack declares', async () => {
    const { client, requests } = await stand();
    await client.complete({ system: 'system', user: 'user' });
    expect(requests[0]?.body).toMatchObject({
      model: MODEL.name,
      temperature: 0,
      top_p: 1,
      seed: 1248,
      max_tokens: 2048,
      messages: [
        { role: 'system', content: 'system' },
        { role: 'user', content: 'user' },
      ],
    });
  });

  /**
   * The hashes the `agent.model.call` receipt is written from. The receipt itself
   * is the agent's — a model call is a step of its run (`ClinicAgentService`) —
   * and what this client owes it is a hash of the request and of the answer, and
   * the text of neither.
   */
  /**
   * A send that never reached an answer is sent again (SUP-1280).
   *
   * A run is one model call per note, so over the committed corpus a single dropped connection is
   * a note missing from the cohort and a different number on screen — measured once in 360 live
   * calls. The prompt is identical on the second attempt, so the determinism the recording rests
   * on is untouched.
   */
  it('asks again when a completion never reached an answer', async () => {
    const { config, verifier, endpoint, requests } = await stand();
    // The channel is real and pinned; its first send rejects the way a dropped connection does.
    await new RouterModelClient(config, verifier).endpoint();
    const pinned = verifier.channelFor(endpoint.hostname);
    expect(pinned).not.toBeNull();
    let dropped = false;
    const flaky = {
      channelFor: () => ({
        origin: pinned?.origin,
        fetch: async (url: URL, init: unknown) => {
          if (!dropped) {
            dropped = true;
            throw new TypeError('fetch failed');
          }
          return await (pinned as { fetch: (url: URL, init: unknown) => Promise<Response> }).fetch(url, init);
        },
      }),
      verifyModelEndpoint: async () => await verifier.verifyModelEndpoint(),
    } as unknown as PeerVerifier;

    const completion = await new RouterModelClient(config, flaky).complete({ system: 'system', user: 'user' });

    expect(dropped).toBe(true);
    expect(completion.text).toBe('{"findings":[]}');
    // One request reached the endpoint: the attempt that never left is not one of them, and the
    // one that did carried the same prompt.
    expect(requests).toHaveLength(1);
    expect(requests[0]?.path).toBe('/v1/chat/completions');
  });

  it('hands back a hash of the prompt and of the completion', async () => {
    const { client } = await stand();
    const completion = await client.complete({ system: 'system', user: 'user with a note in it' });
    expect(completion.promptHash).toMatch(/^sha256\/[\w-]{43}$/);
    expect(completion.completionHash).toMatch(/^sha256\/[\w-]{43}$/);
    expect(completion.promptHash).not.toBe(completion.completionHash);
  });

  it('reports a hardware-bound binding when that is what the endpoint presents', async () => {
    const { client } = await stand({ signerChallenge: HARDWARE_BOUND });
    expect((await client.endpoint()).signerHardwareBound).toBe(true);
  });
});

describe('the Router is not called when it cannot be verified', () => {
  it('refuses when the pack approves a different digest', async () => {
    const { client, requests } = await stand({ approveDigest: 'a'.repeat(64) });
    await expect(client.complete({ system: 's', user: 'u' })).rejects.toThrow(ModelUnavailableError);
    expect(requests).toEqual([]);
  });

  /**
   * The waiver is about the signer binding and nothing else. A root this pack did
   * not pin is still a root this node does not trust, so an endpoint whose chain
   * has no anchor here is refused before a byte of a prompt leaves.
   */
  it('refuses when no root is pinned for the endpoint’s cloud', async () => {
    const { client, requests } = await stand({ pinRootForCloud: 'some-other-cloud' });
    await expect(client.complete({ system: 's', user: 'u' })).rejects.toThrow(/no attestation root is pinned/);
    expect(requests).toEqual([]);
  });

  it('refuses when the pack declares no model endpoint at all', async () => {
    const { pack, officer } = await buildPack({ organization: 'clinic', roots: [], peers: [], approvedDigests: [] });
    const trust = await TrustStore.load(pack, { expectedOfficerKid: officer.kid });
    const receipts = new RecordingReceipts();
    const client = new RouterModelClient(clinicConfig({ trust, model: MODEL }), new PeerVerifier({ trust, receipts }));
    await expect(client.endpoint()).rejects.toThrow(/declares no model endpoint/);
  });

  it('refuses in a deployment whose pack carries no model at all', async () => {
    const { client } = await stand();
    const withoutModel = new RouterModelClient(
      clinicConfig({ model: null }),
      // The verifier is irrelevant here: the refusal happens before it is asked.
      new PeerVerifier({ trust: clinicConfig().trust }),
    );
    await expect(withoutModel.endpoint()).rejects.toThrow(/declares no model dependency/);
    expect(await client.endpoint()).toBeDefined();
  });

  it('reports a non-2xx from the endpoint without quoting its body', async () => {
    const { client } = await stand({ status: 503, completion: { error: 'upstream model is overloaded' } });
    await expect(client.complete({ system: 's', user: 'u' })).rejects.toThrow(/answered 503/);
    await expect(client.complete({ system: 's', user: 'u' })).rejects.not.toThrow(/overloaded/);
  });

  it('refuses a completion with no text in it', async () => {
    const { client } = await stand({ completion: { choices: [] } });
    await expect(client.complete({ system: 's', user: 'u' })).rejects.toThrow(/no choices/);
  });
});
