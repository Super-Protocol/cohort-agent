import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';

import { RECORDS_CONFIG, type RecordsConfig } from '../config.js';
import { type Dataset, loadDataset } from './corpus.js';

/**
 * The organization's notes, loaded once at start-up.
 *
 * A deployment whose pack carries no dataset pointer has none, and that is a
 * configuration state rather than a failure: the same image runs in all five
 * organizations and only the Clinic holds records (architecture 1.1). A pointer
 * that is set and unreadable *is* a failure, and the server refuses to start.
 */
@Injectable()
export class DatasetProvider implements OnModuleInit {
  readonly #logger = new Logger(DatasetProvider.name);
  #dataset: Dataset | null = null;

  constructor(@Inject(RECORDS_CONFIG) private readonly config: RecordsConfig) {}

  onModuleInit(): void {
    if (this.config.datasetDirectory === null) {
      this.#logger.log('no dataset pointer in this organization pack; the tools answer "no dataset"');
      return;
    }
    this.#dataset = loadDataset(this.config.datasetDirectory);
    const { datasetId, noteCount, corpusVersion } = this.#dataset.descriptor;
    this.#logger.log(`dataset ${datasetId}: ${noteCount} synthetic notes, corpus version ${corpusVersion}`);
  }

  get dataset(): Dataset | null {
    return this.#dataset;
  }
}
