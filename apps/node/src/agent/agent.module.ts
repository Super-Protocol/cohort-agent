import { Module } from '@nestjs/common';

import { ClinicAgentService } from './clinic-agent.service.js';
import { GuardrailsService } from './model/guardrails.service.js';
import { MODEL } from './model/model.port.js';
import { RouterModelClient } from './model/router-model.client.js';
import { PharmaAgentService } from './pharma-agent.service.js';
import { McpRecordsClient, RECORDS } from './records.client.js';
import { SessionStateService } from './session-state.service.js';

/**
 * The local agent (SUP-1248): the Clinic's reading side, Pharma's asking side,
 * and the two ports they go through.
 *
 * `MODEL` and `RECORDS` are tokens rather than classes so that the end-to-end
 * suite can run the whole agent against a deterministic model and a real
 * `records-mcp`, without the agent being written differently for a test. Both
 * implementations are the real ones in an image.
 */
@Module({
  providers: [
    ClinicAgentService,
    GuardrailsService,
    PharmaAgentService,
    SessionStateService,
    { provide: MODEL, useClass: RouterModelClient },
    { provide: RECORDS, useClass: McpRecordsClient },
  ],
  exports: [ClinicAgentService, PharmaAgentService, SessionStateService, GuardrailsService, MODEL, RECORDS],
})
export class AgentModule {}
