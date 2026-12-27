import 'reflect-metadata';

import { Logger } from '@nestjs/common';

/**
 * MCP server over the organization's synthetic notes. Present in every
 * deployment and inert where the organization pack carries no dataset pointer
 * (architecture 1.1). Implemented in SUP-1248.
 */
async function bootstrap(): Promise<void> {
  Logger.log('records-mcp is a stage-3 component (SUP-1248); nothing is served yet', 'Bootstrap');
}

await bootstrap();
