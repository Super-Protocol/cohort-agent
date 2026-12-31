import type { ExportSchedule } from '@cohort-agent/schemas';
import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';

import { NODE_CONFIG, type NodeConfig } from '../config/node-config.js';
import { SettingsService } from '../settings/settings.service.js';
import { OrganizationStateService } from '../state/organization-state.service.js';
import type { SealedState } from '../state/sealed-state.js';
import { SigningKeyService, STATE_VERSION } from '../state/signing-key.service.js';
import { StateArchiveService } from './state-archive.service.js';

/**
 * The scheduled export the organization settings name (ADR-010 §5.4, §3.7).
 *
 * `organizationSettings.export` carries `schedule` — `off`, `daily` or `weekly` —
 * and `includePrivate`, signed into `settings/<g>.json` like every other
 * organization setting. This is the machinery that setting describes: a timer
 * that writes the archive of {@link StateArchiveService} onto the state claim,
 * sealed, on the interval the document in force declares, and writes nothing at
 * all where it says `off`.
 *
 * ## What a scheduled export is for, said plainly
 *
 * It writes **to the claim**, which is the claim that does not survive the two
 * events the export exists for: a listing version move and a boot of the
 * confidential VM both leave a new, empty claim (§3.1). So the file itself is not
 * the durability — what the schedule buys is that a current archive **exists** at
 * the moment an officer needs one, rather than depending on somebody having
 * remembered to press a button before a planned version move. The officer still
 * downloads it; `GET /internal/console/export` is how, and the newest scheduled
 * archive is what the officer would otherwise have had to take by hand.
 *
 * Saying that out loud rather than implying durability the volume does not have
 * is the honest shape of this setting. A sink outside the claim would need a
 * service for the node to push to, and sharing state through anything but the
 * claim and the published ledger is not a thing this architecture does.
 *
 * ## Why a poll and not one timer per schedule
 *
 * The schedule is a **setting**, so it moves while the node runs: an officer who
 * changes `daily` to `weekly` at noon is not asking for the next export to be
 * cancelled and nothing is owed a reschedule. So this wakes on a fixed tick, reads
 * the document in force, and asks one question — is the newest archive on the
 * claim older than the interval the settings declare. A timer rebuilt on every
 * settings apply would be a timer whose next firing depends on when the last
 * apply happened, which is not what "daily" means.
 *
 * The tick is `unref`'d: a Node process whose only live handle is this would be a
 * process that never exits, and every end-to-end suite in this repository starts
 * and stops real nodes.
 */
@Injectable()
export class ExportScheduleService implements OnModuleInit, OnModuleDestroy {
  readonly #log = new Logger(ExportScheduleService.name);
  #tick: NodeJS.Timeout | null = null;
  /** One run at a time: a tick that fired while the previous export was writing. */
  #running = false;

  constructor(
    @Inject(NODE_CONFIG) private readonly config: NodeConfig,
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(OrganizationStateService) private readonly state: OrganizationStateService,
    @Inject(SigningKeyService) private readonly keys: SigningKeyService,
    @Inject(StateArchiveService) private readonly archive: StateArchiveService,
  ) {}

  onModuleInit(): void {
    // A deployment with no state volume has nothing to export and no setting to
    // read it off: its settings are the pack's and nothing is signed (§7.4).
    if (!this.state.durable) return;
    this.#tick = setInterval(() => {
      void this.run().catch((cause: unknown) => {
        // A failed scheduled export is a log line and never a stopped node: the
        // archive is a convenience on top of state that is already durable across
        // everything a restart can do, and a node that fell over because a timer
        // could not write a file would be a node whose availability hangs off it.
        this.#log.warn(`the scheduled export of ${this.config.organization} failed: ${messageOf(cause)}`);
      });
    }, TICK_MS);
    this.#tick.unref();
  }

  onModuleDestroy(): void {
    if (this.#tick !== null) clearInterval(this.#tick);
    this.#tick = null;
  }

  /**
   * One tick: take an archive if the schedule says one is due.
   *
   * Public because the suites drive it directly — a test that waited an hour for
   * a tick would be a test nobody runs — and because there is nothing here a
   * caller could ask for that the settings do not already decide.
   *
   * Answers what it did, so a reader of a suite or a log can tell "the schedule is
   * off" from "one is not due yet" from "one was written". Three different facts,
   * and an export that reported only the last would make the first two look the
   * same as a failure.
   */
  async run(now: Date = new Date()): Promise<ScheduledExport> {
    const { schedule, includePrivate } = this.#schedule();
    if (schedule === 'off') return { wrote: false, reason: 'off' };
    if (!this.state.durable) return { wrote: false, reason: 'no-state' };
    if (this.#running) return { wrote: false, reason: 'running' };

    const due = INTERVAL_MS[schedule];
    const newest = await this.#newest();
    if (newest !== undefined && now.getTime() - newest.getTime() < due) {
      return { wrote: false, reason: 'not-due', newest: newest.toISOString() };
    }

    this.#running = true;
    try {
      const sealed = this.#sealed();
      const archive = await this.archive.export({ includePrivate });
      const path = exportPath(archive.exportedAt);
      /* Sealed like everything else on the claim (§3.2). It has to be: the volume
         is outside the TEE, and an archive carrying the private store in clear
         would hand a host operator the very access tokens the sealed private
         store exists to keep from them — and one carrying only the published half
         would still be a document a host could rewrite into a chain the officer
         never applied, waiting to be re-imported.

         Generation 0 as the envelope's additional authenticated data, like
         `keys.json` and `private/actors.json`: the path carries a timestamp and no
         generation, and there is no second slot an archive could be moved into
         that the path does not already separate. */
      await sealed.put(path, 0, archive);
      await this.#prune(sealed, path);
      this.#log.log(
        `the ${schedule} export of ${this.config.organization} wrote ${path} at generation ${archive.source.generation}`,
      );
      return { wrote: true, reason: schedule, path, newest: archive.exportedAt };
    } finally {
      this.#running = false;
    }
  }

  /** The archives on the claim, newest first. Served to the suites and to the prune. */
  async list(): Promise<string[]> {
    const sealed = this.keys.sealed;
    if (sealed === null) return [];
    return (await sealed.list(EXPORT_DIRECTORY))
      .filter((name) => name.endsWith('.json'))
      .sort()
      .reverse();
  }

  /** The export schedule in force, off the settings document (§5.4). */
  #schedule(): ExportSchedule {
    return this.settings.organization.export;
  }

  /** When the newest archive on the claim was written, out of its own file name. */
  async #newest(): Promise<Date | undefined> {
    const newest = (await this.list())[0];
    if (newest === undefined) return undefined;
    const stamp = Date.parse(stampOf(newest));
    return Number.isNaN(stamp) ? undefined : new Date(stamp);
  }

  /**
   * Keep the newest {@link KEPT} archives and no more.
   *
   * The claim is 1 Gi and permanent for the listing version (§3.1), and an
   * archive is the whole of both chains plus the ledger — the one thing on this
   * volume that grows with the chain *and* is written on a timer. Two is enough
   * for what the schedule is for: the newest, and the one before it for an officer
   * who finds the newest was taken mid-something.
   */
  async #prune(sealed: SealedState, keep: string): Promise<void> {
    const archives = await this.list();
    for (const name of archives.slice(KEPT)) {
      const path = `${EXPORT_DIRECTORY}/${name}`;
      if (path === keep) continue;
      await sealed.forget(path);
    }
  }

  #sealed(): SealedState {
    const sealed = this.keys.sealed;
    if (sealed === null) {
      throw new Error('this deployment holds no state volume to write a scheduled export onto');
    }
    return sealed;
  }
}

/** What one tick did, and why. */
export interface ScheduledExport {
  wrote: boolean;
  reason: 'off' | 'no-state' | 'running' | 'not-due' | 'daily' | 'weekly';
  /** The slot it wrote, on the tick that wrote one. */
  path?: string;
  /** When the newest archive on the claim was taken. */
  newest?: string;
}

/** The archives' own directory under the state claim, beside `applied/` and `trust/`. */
export const EXPORT_DIRECTORY = `${STATE_VERSION}/exports`;
/**
 * How often the schedule is re-read and the newest archive's age compared.
 *
 * An hour: the two intervals the setting offers are a day and a week, so a tick
 * finer than this would be a tick that reads a settings document sixty times to
 * learn the same thing, and one coarser would make "daily" mean "daily, give or
 * take a shift".
 *
 * **The first tick is an hour after start, not at it** (CTO review of #112), and
 * that is the behaviour rather than an oversight. An export at start-up would run
 * on every Pod restart — a reschedule inside the VM, an `unpublish → reconfigure
 * → publish`, a crash loop — and each one would take a full archive of both
 * chains and the ledger while the node is still opening its state. What the
 * schedule is for is an archive that is current within a day or a week, and an
 * hour's delay on a daily interval is inside that by a factor of twenty-four. An
 * officer who wants one *now* has `GET /internal/console/export`, which is the
 * interface for a deliberate export and does not wait for anything.
 */
const TICK_MS = 60 * 60 * 1000;
const INTERVAL_MS: Record<'daily' | 'weekly', number> = {
  daily: 24 * 60 * 60 * 1000,
  weekly: 7 * 24 * 60 * 60 * 1000,
};
/** How many archives the claim keeps — see {@link ExportScheduleService.#prune}. */
const KEPT = 2;

/** `exports/<timestamp>.json`, with the colons a file name cannot carry replaced. */
function exportPath(exportedAt: string): string {
  return `${EXPORT_DIRECTORY}/${exportedAt.replace(/[:.]/g, '-')}.json`;
}

/** The instant a file name was written at, back out of it. */
function stampOf(name: string): string {
  const stem = name.replace(/\.json$/, '');
  // `2026-12-31T19-25-28-773Z` back to `2026-12-31T19:25:28.773Z`: the date half
  // keeps its hyphens, the time half gets its colons and its dot back.
  return stem.replace(/T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z$/, 'T$1:$2:$3.$4Z');
}

function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
