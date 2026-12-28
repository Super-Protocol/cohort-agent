import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { assembleBundle } from './verify/fetch.js';
import { renderJson, renderText } from './verify/render.js';
import { verifyBundle } from './verify/verify.js';

export interface CommandOutput {
  out(text: string): void;
  err(text: string): void;
}

/**
 * The `verify` subcommand: parse, assemble if asked to, check, print, exit.
 *
 * The exit code is the verdict and nothing else: `0` for VERIFIED, `1` for FAILED, `2` for a
 * command this tool could not run at all. A "not proven" line never changes it — it is printed,
 * and what it says is that a clause was not checked, which is not the same claim as a clause that
 * came out wrong (ADR-006 decision 6).
 */
export async function verifyCommand(argv: readonly string[], output: CommandOutput): Promise<number> {
  let values: {
    from?: string;
    session?: string;
    out?: string;
    json?: boolean;
    verbose?: boolean;
    collateral?: boolean;
  };
  let positionals: string[];
  try {
    const parsed = parseArgs({
      args: [...argv],
      allowPositionals: true,
      options: {
        from: { type: 'string' },
        session: { type: 'string' },
        out: { type: 'string' },
        json: { type: 'boolean' },
        verbose: { type: 'boolean' },
        collateral: { type: 'boolean' },
      },
    });
    values = parsed.values;
    positionals = parsed.positionals;
  } catch (cause) {
    output.err(`cohort-agent verify: ${cause instanceof Error ? cause.message : String(cause)}\n`);
    return 2;
  }

  let bundleDir = positionals[0];

  if (values.from !== undefined) {
    if (bundleDir !== undefined) {
      output.err('cohort-agent verify: pass a bundle directory or --from, not both\n');
      return 2;
    }
    const hosts = values.from
      .split(',')
      .map((host) => host.trim())
      .filter((host) => host.length > 0);
    if (hosts.length === 0) {
      output.err('cohort-agent verify: --from needs at least one hostname\n');
      return 2;
    }
    const out = values.out ?? (await mkdtemp(join(tmpdir(), 'cohort-receipts-')));
    try {
      const assembled = await assembleBundle({
        hosts,
        out,
        ...(values.session === undefined ? {} : { sessionId: values.session }),
      });
      for (const problem of assembled.problems) output.err(`! ${problem}\n`);
      output.err(
        `assembled session ${assembled.sessionId} from ${assembled.parts.length} host(s) into ${assembled.bundleDir}\n`,
      );
      bundleDir = assembled.bundleDir;
    } catch (cause) {
      output.err(`cohort-agent verify: ${cause instanceof Error ? cause.message : String(cause)}\n`);
      return 2;
    }
  }

  if (bundleDir === undefined) {
    output.err('cohort-agent verify: a bundle directory or --from <hostnames> is required\n');
    return 2;
  }

  let report: Awaited<ReturnType<typeof verifyBundle>>;
  try {
    report = await verifyBundle(bundleDir, { collateral: values.collateral ?? false });
  } catch (cause) {
    output.err(`cohort-agent verify: ${cause instanceof Error ? cause.message : String(cause)}\n`);
    return 2;
  }

  const options = values.verbose === true ? { verbose: true } : {};
  output.out(values.json === true ? renderJson(report, options) : renderText(report, options));
  return report.verdict === 'VERIFIED' ? 0 : 1;
}
