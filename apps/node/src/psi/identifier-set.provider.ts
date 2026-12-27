import { Inject, Injectable, Logger, type OnModuleInit } from '@nestjs/common';

import { NODE_CONFIG, type NodeConfig } from '../config/node-config.js';
import { holdsIdentifiers, type IdentifierSet, loadIdentifierSet } from './identifier-set.js';

/**
 * This organization's pseudonymous identifier set, loaded once at start-up.
 *
 * A deployment whose dataset holds notes has none, and that is a role rather than a failure: the
 * same image runs in all five organizations, the Clinic's dataset is notes and a laboratory's is
 * identifiers (architecture 1.1). A pointer that is set and unreadable *is* a failure, and
 * `loadIdentifierSet` throws — the node refuses to start rather than answer a PSI round with a set
 * it could not fully parse, which would silently be a smaller intersection.
 */
@Injectable()
export class IdentifierSetProvider implements OnModuleInit {
  readonly #logger = new Logger(IdentifierSetProvider.name);
  #set: IdentifierSet | null = null;

  constructor(@Inject(NODE_CONFIG) private readonly config: NodeConfig) {}

  onModuleInit(): void {
    const directory = this.config.datasetDirectory;
    if (directory === null) {
      this.#logger.log('no dataset pointer in this organization pack; this node answers no PSI round');
      return;
    }
    if (!holdsIdentifiers(directory)) {
      this.#logger.log(`${directory} holds no identifier set; this node answers no PSI round`);
      return;
    }
    this.#set = loadIdentifierSet(directory);
    // The size and not the identifiers, and only the size: it is public in every candidate
    // protocol, and nothing else about the file belongs in a log.
    this.#logger.log(`identifier set loaded: ${this.#set.size} pseudonyms from ${directory}`);
  }

  /** The set this node intersects with, or `null` where this organization holds notes instead. */
  get set(): IdentifierSet | null {
    return this.#set;
  }
}
