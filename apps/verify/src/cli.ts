/**
 * `cohort-agent` — the tools a human runs outside a node.
 *
 * A plain Node CLI with no DI container, so that the one tool a sceptic runs stays small enough
 * to read and fast enough to start. Two commands live here, and both are deliberately outside
 * every service image: `policy pin-root`, which is how a cloud root enters an organization pack
 * (SUP-1242), and `verify`, which re-checks a receipt bundle offline (SUP-1250). They are the
 * only code allowed to depend on the BUSL-1.1 attestation packages (ADR-002, SUP-1260).
 */
import { pinRoot } from './pin-root/pin-root.js';

const USAGE = `usage:
  cohort-agent policy pin-root <cloud-hostname> [--cloud <name>] [--operator <id>] [--out <file>] [--offline]
  cohort-agent verify <bundle-directory>

  --offline  dry run: check the quote's integrity and its binding to the root's key without
             reaching Intel's collateral, Super Protocol's measurement registry or Microsoft
             Azure Attestation. Those clauses are reported as not evaluated, which means the
             root is never pinned — a pin needs every clause.
`;

async function main(argv: string[]): Promise<number> {
  const [first, ...rest] = argv;
  if (first === undefined || first === '--help' || first === '-h') {
    process.stdout.write(USAGE);
    return first === undefined ? 2 : 0;
  }

  if (first === 'policy' && rest[0] === 'pin-root') {
    return pinRootCommand(rest.slice(1));
  }

  if (first === 'verify') {
    process.stderr.write('cohort-agent: bundle verification is implemented in SUP-1250\n');
    return 1;
  }

  process.stderr.write(`cohort-agent: unknown command "${first}"\n${USAGE}`);
  return 2;
}

async function pinRootCommand(argv: string[]): Promise<number> {
  const hostname = argv.find((value) => !value.startsWith('--'));
  if (!hostname) {
    process.stderr.write(`cohort-agent: pin-root needs a cloud hostname\n${USAGE}`);
    return 2;
  }

  const result = await pinRoot({
    hostname,
    operator: option(argv, '--operator') ?? process.env.USER ?? 'unknown',
    ...(option(argv, '--cloud') ? { cloud: option(argv, '--cloud') as string } : {}),
    ...(option(argv, '--out') ? { out: option(argv, '--out') as string } : {}),
    offline: argv.includes('--offline'),
  });

  for (const line of result.report) {
    process.stdout.write(`${line}\n`);
  }
  if (!result.ok) {
    process.stderr.write(`REFUSED: ${result.error}\n`);
    return 1;
  }
  process.stdout.write(`PINNED ${result.root.name} (${result.root.fingerprint}) for cloud ${result.root.cloud}\n`);
  return 0;
}

function option(argv: string[], name: string): string | undefined {
  const index = argv.indexOf(name);
  return index >= 0 ? argv[index + 1] : undefined;
}

process.exitCode = await main(process.argv.slice(2));
