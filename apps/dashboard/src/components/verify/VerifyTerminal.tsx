import { copy } from '@/copy/dashboard';
import { cn } from '@/lib/cn';
import type { VerifyLine, VerifyLineTone } from '@/lib/session';

const LINE_TONE: Record<VerifyLine['kind'], string> = {
  /* The verdict is the frame: one word, read from across a room — whichever word it is. */
  headline: 'text-3xl font-semibold tracking-wide',
  ok: 'text-terminal-foreground',
  warn: 'text-terminal-warn',
  fail: 'text-terminal-fail',
  dim: 'text-terminal-dim',
};

/**
 * The verdict's colour, read off the line and never decided from its text.
 *
 * All three verdicts are headlines and none of them carries a mark, so NOT VERIFIED is as much a
 * headline as VERIFIED — the failure frame is the one the demo is about, and it is not body type
 * under a `×` line.
 */
const VERDICT_TONE: Record<VerifyLineTone, string> = {
  ok: 'text-terminal-ok',
  warn: 'text-terminal-warn',
  fail: 'text-terminal-fail',
};

const LINE_MARK: Record<VerifyLine['kind'], string> = {
  headline: '',
  ok: '✓ ',
  warn: '! ',
  fail: '× ',
  dim: '  ',
};

export interface VerifyTerminalProps {
  status: 'idle' | 'running' | 'done';
  /**
   * The CLI's own stdout, one entry per line, classified by the CLI — not text this
   * component writes. The dashboard streams it from the `verify` process; nothing
   * here is composed for the camera, and a line the CLI could not prove arrives as
   * `not proven` rather than as silence.
   */
  lines: VerifyLine[];
  /** The directory the command ran over, shown in the prompt. */
  bundlePath: string;
  className?: string;
}

/**
 * The closing scene: a terminal, kept a terminal in both themes, because that is
 * the one surface the audience already trusts to be unstyled.
 *
 * Each line carries a mark as well as a colour, so a colour-blind viewer and a
 * grayscale print of the frame both still read pass from fail.
 */
/**
 * A stable key per line without using its position.
 *
 * The transcript is append-only and two identical lines are valid output, so the
 * key is the line plus which occurrence of it this is: appending never changes an
 * earlier line's key, and nothing is identified by an index that a later render
 * could shift.
 */
function keyLines(lines: VerifyLine[]) {
  const seen = new Map<string, number>();
  return lines.map((line) => {
    const base = `${line.kind}:${line.text}`;
    const occurrence = (seen.get(base) ?? 0) + 1;
    seen.set(base, occurrence);
    return { line, key: `${base}#${occurrence}` };
  });
}

export function VerifyTerminal({ status, lines, bundlePath, className }: VerifyTerminalProps) {
  return (
    <section
      className={cn(
        'flex min-w-0 flex-col gap-3 rounded-lg border border-border bg-terminal-background p-6',
        className,
      )}
      aria-labelledby="verify-title"
    >
      <h2 id="verify-title" className="sr-only">
        {copy.verify.title}
      </h2>

      <p className="font-mono text-base break-all text-terminal-dim">
        <span className="text-terminal-ok">{'$ '}</span>
        <span className="text-terminal-foreground">{`${copy.verify.title} ${bundlePath}`}</span>
      </p>

      {status === 'idle' ? (
        <p className="font-mono text-base text-terminal-dim">{copy.verify.idle}</p>
      ) : lines.length === 0 ? (
        <p className="font-mono text-base text-terminal-dim">
          {status === 'running' ? copy.verify.running : copy.verify.emptyBundle}
        </p>
      ) : (
        <ol className="flex flex-col gap-1">
          {keyLines(lines).map(({ line, key }, index) => (
            <li
              key={key}
              className={cn(
                // `pre-wrap`, because the CLI pads its names and verdicts into columns and a
                // browser's `normal` collapses them: the ADMITTED / DECLINED / BLOCKED column of
                // the pair lines is computed on the other side of the process boundary, and this is
                // the surface that gets filmed. `break-words` still carries an unbroken digest.
                'animate-reveal-step font-mono text-base leading-relaxed break-words whitespace-pre-wrap',
                LINE_TONE[line.kind],
                line.tone === undefined ? undefined : VERDICT_TONE[line.tone],
              )}
              style={{ '--reveal-delay': `${index * 45}ms` } as React.CSSProperties}
            >
              <span aria-hidden="true">{LINE_MARK[line.kind]}</span>
              {line.text}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
