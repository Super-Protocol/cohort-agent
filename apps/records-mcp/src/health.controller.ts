import { Controller, Get, Inject } from '@nestjs/common';

import { DatasetProvider } from './records/dataset.provider.js';

/**
 * Liveness for the chart's readiness probe, which calls `/healthz` on localhost
 * (SUP-1269). It reports whether a dataset is loaded and how many notes are in it,
 * and never a record: a deployment with no dataset pointer is inert by design, and
 * the answer says so rather than looking like a server that failed to start.
 */
@Controller()
export class HealthController {
  constructor(@Inject(DatasetProvider) private readonly datasets: DatasetProvider) {}

  @Get('healthz')
  health(): { status: 'ok'; component: 'records-mcp'; dataset: string | null; notes: number } {
    const dataset = this.datasets.dataset;
    return {
      status: 'ok',
      component: 'records-mcp',
      dataset: dataset?.descriptor.datasetId ?? null,
      notes: dataset?.notes.length ?? 0,
    };
  }
}
