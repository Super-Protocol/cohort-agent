import { Controller, Get, Inject } from '@nestjs/common';

import { DatasetProvider } from './records/dataset.provider.js';

/** Liveness for the chart. It reports whether a dataset is loaded, never a record. */
@Controller('health')
export class HealthController {
  constructor(@Inject(DatasetProvider) private readonly datasets: DatasetProvider) {}

  @Get()
  health(): { status: 'ok'; dataset: string | null; notes: number } {
    const dataset = this.datasets.dataset;
    return {
      status: 'ok',
      dataset: dataset?.descriptor.datasetId ?? null,
      notes: dataset?.notes.length ?? 0,
    };
  }
}
