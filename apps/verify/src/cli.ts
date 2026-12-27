/**
 * `verify` — offline verification of a receipt bundle (ADR-006, SUP-1250).
 *
 * A plain Node CLI with no DI container, so that the one tool a sceptic runs
 * stays small enough to read and fast enough to start.
 */
function main(argv: string[]): number {
  const [command] = argv;
  if (command === undefined || command === '--help' || command === '-h') {
    process.stdout.write('usage: verify <bundle-directory>\n');
    return command === undefined ? 2 : 0;
  }
  process.stderr.write('verify: bundle verification is implemented in SUP-1250\n');
  return 1;
}

process.exitCode = main(process.argv.slice(2));
