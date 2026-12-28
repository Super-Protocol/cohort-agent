import type { AddressInfo } from 'node:net';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { AppModule } from '../app.module.js';
import { RECORDS_CONFIG, type RecordsConfig } from '../config.js';
import { TOOL_NAMES } from '../mcp/records-server.js';
import { CLINIC_DATASET } from './paths.js';

/**
 * The server as `node` reaches it: a real MCP client, the Streamable HTTP
 * transport, over the real Nest application. What is asserted is the protocol
 * surface — the tool list, the annotations and the payloads — because that is
 * the contract the agent's tool loop is written against.
 */
async function startServer(config: Partial<RecordsConfig>): Promise<{ app: INestApplication; url: URL }> {
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(RECORDS_CONFIG)
    .useValue({ datasetDirectory: null, host: '127.0.0.1', port: 0, ...config } satisfies RecordsConfig)
    .compile();

  const app = moduleRef.createNestApplication<NestExpressApplication>();
  app.useBodyParser('json', { limit: '1mb' });
  await app.init();
  await app.listen(0, '127.0.0.1');
  const { port } = app.getHttpServer().address() as AddressInfo;
  return { app, url: new URL(`http://127.0.0.1:${port}/mcp`) };
}

async function connect(url: URL): Promise<Client> {
  const client = new Client({ name: 'cohort-agent-node-test', version: '0.0.0' });
  await client.connect(new StreamableHTTPClientTransport(url));
  return client;
}

/** The JSON a tool answers with, in its one text part. */
function payload(result: unknown): unknown {
  const content = (result as { content?: unknown }).content as Array<{ type: string; text: string }>;
  expect(content).toHaveLength(1);
  expect(content[0]?.type).toBe('text');
  return JSON.parse(content[0]?.text ?? 'null');
}

describe('records-mcp with the Clinic dataset', () => {
  let app: INestApplication;
  let client: Client;

  beforeAll(async () => {
    const started = await startServer({ datasetDirectory: CLINIC_DATASET });
    app = started.app;
    client = await connect(started.url);
  });

  afterAll(async () => {
    await client.close();
    await app.close();
  });

  it('advertises exactly the three read-only tools of architecture 5.3', async () => {
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name).sort()).toEqual([...TOOL_NAMES].sort());
    for (const tool of tools) {
      expect(tool.annotations?.readOnlyHint).toBe(true);
      expect(tool.annotations?.destructiveHint).toBe(false);
    }
  });

  it('narrows, reads and searches over the real corpus', async () => {
    const candidates = payload(
      await client.callTool({ name: 'list_cohort_candidates', arguments: { terms: ['c50.9'], limit: 500 } }),
    ) as { noteCount: number; candidates: Array<{ noteId: string }> };
    expect(candidates.noteCount).toBe(120);
    expect(candidates.candidates).toHaveLength(79);

    const first = candidates.candidates[0]?.noteId ?? '';
    const note = payload(await client.callTool({ name: 'read_note', arguments: { noteId: first } })) as {
      found: boolean;
      text: string;
    };
    expect(note.found).toBe(true);
    expect(note.text).toContain('DISCHARGE SUMMARY');

    const search = payload(
      await client.callTool({ name: 'search_notes', arguments: { terms: ['ECOG'], limit: 4 } }),
    ) as { matches: unknown[]; truncated: boolean };
    expect(search.matches).toHaveLength(4);
    expect(search.truncated).toBe(true);
  });

  /**
   * The narrowing tool with nothing to narrow by answers with the corpus (SUP-1280). `search_notes`
   * still refuses an empty list below: its answer is lines around a needle, and there is no needle.
   */
  it('answers list_cohort_candidates with every note when no term is given', async () => {
    const result = payload(
      await client.callTool({ name: 'list_cohort_candidates', arguments: { terms: [], limit: 500 } }),
    ) as { noteCount: number; candidates: Array<{ noteId: string; matchedTerms: string[] }>; truncated: boolean };
    expect(result.candidates).toHaveLength(120);
    expect(result.noteCount).toBe(120);
    expect(result.truncated).toBe(false);
    expect(result.candidates[0]?.matchedTerms).toEqual([]);
  });

  it('refuses an argument list the tool schema does not admit', async () => {
    for (const call of [
      { name: 'read_note', arguments: {} },
      { name: 'search_notes', arguments: { terms: [] } },
      { name: 'search_notes', arguments: { terms: ['c50.9'], limit: 10_000 } },
    ]) {
      const result = (await client.callTool(call)) as { isError?: boolean; content: Array<{ text: string }> };
      expect(result.isError).toBe(true);
      expect(result.content[0]?.text).toMatch(/validation error/i);
    }
  });

  /**
   * There is no write path to a record in this application, so there is no tool
   * that could be called to create one. Asserted as the absence of a name rather
   * than as a refusal: a refusing write tool would still be a write tool in the
   * Agent Card a reviewer reads.
   */
  it('has no tool that writes, deletes or exports', async () => {
    const { tools } = await client.listTools();
    for (const tool of tools) {
      expect(tool.name).not.toMatch(/write|create|update|delete|export|upload|send/);
    }
  });
});

describe('records-mcp in a deployment with no dataset', () => {
  let app: INestApplication;
  let client: Client;

  beforeAll(async () => {
    const started = await startServer({ datasetDirectory: null });
    app = started.app;
    client = await connect(started.url);
  });

  afterAll(async () => {
    await client.close();
    await app.close();
  });

  /**
   * Pharma and the laboratories run this same image with no dataset pointer. The
   * tool list must not differ between deployments — one listing version attests
   * to one digest, and a node whose advertised surface depended on its Secret
   * would make "approved digest" mean less than it says (ADR-007 item 6).
   */
  it('still advertises the same tools', async () => {
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name).sort()).toEqual([...TOOL_NAMES].sort());
  });

  it('answers every call with "no dataset" rather than with an empty corpus', async () => {
    for (const name of TOOL_NAMES) {
      const args = name === 'read_note' ? { noteId: 'CLN-0001' } : { terms: ['c50.9'] };
      const result = (await client.callTool({ name, arguments: args })) as {
        isError?: boolean;
        content: Array<{ text: string }>;
      };
      expect(result.isError).toBe(true);
      expect(result.content[0]?.text).toContain('no dataset');
    }
  });
});
