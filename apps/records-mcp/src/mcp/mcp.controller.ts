import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { All, Controller, Inject, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';

import { RECORDS_CONFIG, type RecordsConfig } from '../config.js';
import { DatasetProvider } from '../records/dataset.provider.js';
import { createRecordsServer } from './records-server.js';

/**
 * The MCP endpoint, Streamable HTTP, **stateless**.
 *
 * Stateless because the only client is `node` in the same Pod and a session id
 * would add state to a server whose whole job is to answer read-only questions:
 * one `McpServer` and one transport are created per request and closed with it,
 * so a request cannot observe anything another request did.
 */
@Controller('mcp')
export class McpController {
  constructor(
    @Inject(DatasetProvider) private readonly datasets: DatasetProvider,
    @Inject(RECORDS_CONFIG) private readonly config: RecordsConfig,
  ) {}

  @All()
  async handle(@Req() request: Request, @Res() response: Response): Promise<void> {
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    const server = createRecordsServer(this.datasets.dataset, undefined, this.config.dataRoot);
    response.on('close', () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(request, response, request.body);
  }
}
