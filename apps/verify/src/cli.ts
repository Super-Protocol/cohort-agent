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
import { verifyCommand } from './verify-command.js';

const USAGE = `usage:
  cohort-agent policy pin-root <cloud-hostname> [--cloud <name>] [--operator <id>] [--out <file>] [--offline]
  cohort-agent verify <bundle-directory> [--trust <dir>] [--json] [--verbose] [--collateral]
  cohort-agent verify --from <host,host,...> [--session <id>] [--out <dir>] [--trust <dir>] [--json] [--verbose]

  pin-root
  --offline  dry run: check the quote's integrity and its binding to the root's key without
             reaching Intel's collateral, Super Protocol's measurement registry or Microsoft
             Azure Attestation. Those clauses are reported as not evaluated, which means the
             root is never pinned — a pin needs every clause.

  verify
  --from        assemble the bundle from the nodes that published it, one part per hostname,
                before checking it. Each node serves its own part unauthenticated under
                /.well-known/cohort-agent/receipts/<session-id>/.
  --session     which session to assemble; without it each host is asked what it publishes.
  --out         where an assembled bundle is written (default: a temporary directory).
  --trust       the published <organization>/pack.json each organization's officer key and
                pinned roots are held to. Defaults to this repository's policies/. A bundle
                carries the key its own trust section is signed with, so without an anchor the
                strongest thing verify could say is that one party agrees with itself.
                An anchor pack is the deployed pack minus credentials: the anchor reads the
                organization, officer.kid, officer.jwk and trust.roots, while credentials holds
                the Confidential Router API key. An anchor is published — a recording commits
                its packs under recordings/<date>/anchor/ — so verify refuses a pack that still
                carries that field, or any other credential, and names it.
  --json        the whole report, every check of every step, for a machine.
  --verbose     print every check rather than the digest the closing scene shows.
  --collateral  reach Intel's collateral, the measurement registry and Microsoft Azure
                Attestation for the pinned roots' embedded quotes. Off by default: a recorded
                session is checked after its deployments are gone, and the clauses that need
                those services are printed as not proven rather than skipped in silence.

  Exit code: 0 VERIFIED, 1 FAILED, 3 INCOMPLETE (a required part of the bundle is missing),
  2 the command could not be run.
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
    return verifyCommand(rest, {
      out: (text) => process.stdout.write(text),
      err: (text) => process.stderr.write(text),
    });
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
