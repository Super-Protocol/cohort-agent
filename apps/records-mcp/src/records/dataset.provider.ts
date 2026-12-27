import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';

import { RECORDS_CONFIG, type RecordsConfig } from '../config.js';
import { type Dataset, holdsNotes, loadDataset } from './corpus.js';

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
    const directory = this.config.datasetDirectory;
    if (directory === null) {
      this.#logger.log('no dataset pointer in this organization pack; the tools answer "no dataset"');
      return;
    }
    if (!holdsNotes(directory)) {
      // A laboratory's dataset is a set of pseudonymous identifiers, which the PSI party reads and
      // this server does not serve (SUP-1246). Inert, as in a deployment with no pointer at all.
      this.#logger.log(`${directory} holds no notes; the tools answer "no dataset"`);
      return;
    }
    this.#dataset = loadDataset(directory);
    const { datasetId, noteCount, corpusVersion } = this.#dataset.descriptor;
    this.#logger.log(`dataset ${datasetId}: ${noteCount} synthetic notes, corpus version ${corpusVersion}`);
  }

  get dataset(): Dataset | null {
    return this.#dataset;
  }
}
