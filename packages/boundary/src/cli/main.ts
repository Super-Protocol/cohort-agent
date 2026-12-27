import { run } from './policy-set.js';

process.exitCode = await run(process.argv.slice(2));
