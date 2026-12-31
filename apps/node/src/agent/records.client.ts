import type { McpFacts } from '@cohort-agent/schemas';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { Inject, Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import { z } from 'zod';

import { NODE_CONFIG, type NodeConfig } from '../config/node-config.js';

/**
 * The node's MCP client for `records-mcp` (architecture 5.3).
 *
 * `records-mcp` is in the same Pod and listens on localhost; this is the only
 * component that talks to it, and the raw notes it answers with go no further
 * than the model prompt. Nothing from this path is addressable by the egress
 * gateway: the gateway takes a typed message, and a note is not one.
 *
 * It is a transport and nothing else: the `agent.tool.call` receipt is written by
 * `ClinicAgentService`, because reading a note is a step of the agent's run and
 * not a property of how it reached the server — a node wired to a different
 * records implementation must still account for every note it read.
 */

export const searchResultSchema = z
  .object({
    datasetId: z.string(),
    noteCount: z.int(),
    matches: z.array(z.object({ noteId: z.string(), term: z.string(), excerpt: z.string(), line: z.int() }).strict()),
    truncated: z.boolean(),
  })
  .strict();

export const candidateResultSchema = z
  .object({
    datasetId: z.string(),
    noteCount: z.int(),
    candidates: z.array(z.object({ noteId: z.string(), matchedTerms: z.array(z.string()) }).strict()),
    truncated: z.boolean(),
  })
  .strict();

export const noteResultSchema = z
  .object({ noteId: z.string(), found: z.boolean(), text: z.string().optional() })
  .strict();

/**
 * What `list_datasets` answers with (ADR-010 §5.3).
 *
 * Descriptors and a pointer at the bound one. `skipped` carries the descriptors
 * the server found and could not read, so the console can say why a list is short
 * instead of showing a short list.
 */
export const datasetListSchema = z
  .object({
    bound: z.string().nullable(),
    datasets: z.array(
      z
        .object({
          datasetId: z.string(),
          organization: z.string(),
          synthetic: z.boolean(),
          noteCount: z.int().min(0),
          corpusVersion: z.int().min(0),
        })
        .strict(),
    ),
    skipped: z.array(z.string()).optional(),
  })
  .strict();

export type SearchResult = z.infer<typeof searchResultSchema>;
export type CandidateResult = z.infer<typeof candidateResultSchema>;
export type NoteResult = z.infer<typeof noteResultSchema>;
export type DatasetList = z.infer<typeof datasetListSchema>;

export class RecordsUnavailableError extends Error {
  constructor(message: string) {
    super(`the records server is not usable: ${message}`);
    this.name = 'RecordsUnavailableError';
  }
}

export interface RecordsPort {
  listCohortCandidates(terms: readonly string[], limit: number): Promise<CandidateResult>;
  searchNotes(terms: readonly string[], limit: number): Promise<SearchResult>;
  readNote(noteId: string): Promise<NoteResult>;
  /**
   * What the server says it is: the initialize result and the tool list
   * (ADR-010 §9, the `mcp` row of the standards table).
   *
   * Optional on the port, and that is the honest shape rather than a
   * convenience: it is answered by whatever actually speaks MCP, and an
   * implementation that is not a server — the local corpus a unit spec drives —
   * has nothing to report. The node then serves no `mcp` fact and the Overview
   * says "not in this deployment", which is what it would say on a laboratory
   * with no records server at all.
   */
  serverFacts?(): Promise<McpFacts>;
  /**
   * The datasets this image carries, for the console's data-source screen
   * (ADR-010 §5.3).
   *
   * Optional on the port for the reason {@link RecordsPort.serverFacts} is: it is
   * answered by whatever actually speaks MCP, and the local corpus a unit spec
   * drives is not a server. The console then reports `available: false` and lists
   * whatever the signed entity set declares, which is the honest answer on a
   * deployment with no records server at all.
   */
  listDatasets?(): Promise<DatasetList>;
}

export const RECORDS = Symbol('RECORDS');

@Injectable()
export class McpRecordsClient implements RecordsPort, OnModuleDestroy {
  readonly #logger = new Logger(McpRecordsClient.name);
  #client: Client | null = null;
  #connecting: Promise<Client> | null = null;

  constructor(@Inject(NODE_CONFIG) private readonly config: NodeConfig) {}

  async onModuleDestroy(): Promise<void> {
    const client = this.#client;
    this.#client = null;
    this.#connecting = null;
    await client?.close();
  }

  async listCohortCandidates(terms: readonly string[], limit: number): Promise<CandidateResult> {
    return await this.#call('list_cohort_candidates', { terms: [...terms], limit }, candidateResultSchema);
  }

  async searchNotes(terms: readonly string[], limit: number): Promise<SearchResult> {
    return await this.#call('search_notes', { terms: [...terms], limit }, searchResultSchema);
  }

  async readNote(noteId: string): Promise<NoteResult> {
    return await this.#call('read_note', { noteId }, noteResultSchema);
  }

  /**
   * The datasets the server in this Pod carries, and which of them it serves.
   *
   * Read over the same connection every note is read over, because the answer has
   * to be about the server this deployment actually runs: a list composed from
   * this repository's own knowledge of `records-mcp` would be a list that stayed
   * right after somebody wired a different records implementation in.
   */
  async listDatasets(): Promise<DatasetList> {
    return await this.#call('list_datasets', {}, datasetListSchema);
  }

  /**
   * The server's own name, version and tools, as this client negotiated them.
   *
   * Read from the live connection rather than from anything this repository
   * knows about `records-mcp`: the standards table says what the server in
   * *this* Pod is, and a deployment wired to another records implementation must
   * show that one. The tool list is asked for each time because it is a property
   * of the server and not of the connection — a reconnect to a server that
   * advertises a different set must not report the old one.
   */
  async serverFacts(): Promise<McpFacts> {
    const client = await this.#connect();
    const server = client.getServerVersion();
    if (server === undefined) {
      throw new RecordsUnavailableError('the records server did not identify itself in the initialize result');
    }
    const { tools } = await client.listTools();
    return {
      server: server.name,
      ...(typeof server.version === 'string' && server.version !== '' ? { serverVersion: server.version } : {}),
      tools: tools.map((tool) => tool.name),
    };
  }

  async #call<T>(tool: string, args: Record<string, unknown>, schema: z.ZodType<T>): Promise<T> {
    const client = await this.#connect();
    const answer = (await client.callTool({ name: tool, arguments: args })) as {
      isError?: boolean;
      content?: Array<{ type?: string; text?: string }>;
    };
    const text = answer.content?.[0]?.text ?? '';
    if (answer.isError === true) {
      throw new RecordsUnavailableError(`${tool} refused: ${text}`);
    }

    try {
      return schema.parse(JSON.parse(text));
    } catch (cause) {
      throw new RecordsUnavailableError(`${tool} answered something this node does not accept: ${messageOf(cause)}`);
    }
  }

  async #connect(): Promise<Client> {
    if (this.#client !== null) return this.#client;
    this.#connecting ??= this.#open();
    try {
      this.#client = await this.#connecting;
      return this.#client;
    } finally {
      this.#connecting = null;
    }
  }

  async #open(): Promise<Client> {
    const url = this.config.recordsMcpUrl;
    if (url === null) {
      throw new RecordsUnavailableError('this deployment has no records server configured');
    }
    const client = new Client({ name: `cohort-agent-node/${this.config.organization}`, version: '0.0.0' });
    try {
      await client.connect(new StreamableHTTPClientTransport(new URL(url)));
    } catch (cause) {
      throw new RecordsUnavailableError(`${url} could not be reached: ${messageOf(cause)}`);
    }
    this.#logger.log(`records server at ${url} is connected`);
    return client;
  }
}

function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
