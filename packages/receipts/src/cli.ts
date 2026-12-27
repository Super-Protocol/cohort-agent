import { basename, dirname } from 'node:path';
import { parseArgs } from 'node:util';
import { exportBundle } from './bundle.js';
import { ReceiptStore } from './store.js';

export const USAGE = `cohort-receipts export --session <dir> [options]

  --session <dir>        the session directory a node wrote (…/<session-id>)
  --node <name>          this node's name in the bundle (default: the session directory's name)
  --participants a,b     node names the merged bundle will carry (default: this node)
  --started <iso>        session start (default: the earliest span)
  --ended <iso>          session end (default: the latest span)
`;

export interface CliOutput {
  out(text: string): void;
  err(text: string): void;
}

/** The bundle export command. Returns the process exit code. */
export async function runBundleCli(argv: readonly string[], output: CliOutput): Promise<number> {
  const [command, ...rest] = argv;
  if (command !== 'export') {
    output.err(USAGE);
    return command === undefined || command === '--help' || command === '-h' ? 0 : 2;
  }

  const { values } = parseArgs({
    args: [...rest],
    options: {
      session: { type: 'string' },
      node: { type: 'string' },
      participants: { type: 'string' },
      started: { type: 'string' },
      ended: { type: 'string' },
    },
  });

  if (!values.session) {
    output.err(USAGE);
    return 2;
  }

  const sessionDir = values.session.replace(/[/\\]+$/, '');
  const sessionId = basename(sessionDir);
  const node = values.node ?? sessionId;
  const store = await ReceiptStore.open(dirname(sessionDir), sessionId, node);
  const result = await exportBundle(store, {
    ...(values.participants ? { participants: values.participants.split(',') } : {}),
    ...(values.started ? { startedAt: values.started } : {}),
    ...(values.ended ? { endedAt: values.ended } : {}),
  });
  await store.close();

  output.out(
    `${result.bundleDir}\n${result.spans} span(s), ${Object.keys(result.manifest.files).length} file(s) in the manifest\n`,
  );
  return 0;
}
