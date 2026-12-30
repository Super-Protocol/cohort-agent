'use client';

import { useId, useState } from 'react';

import { product } from '@/copy/product';
import { cn } from '@/lib/cn';
import { fill, refusalOf } from '@/lib/product/compose';
import { matchReport, type SessionUnderVerify } from '@/lib/verify-report';

/**
 * Loading the `verify --json` report of this session into the browser (SUP-1355).
 *
 * The rule the whole proof surface rests on is that a node writing a receipt is a
 * claim and `verify` running on a machine that was not part of the session is what
 * makes it a fact. Nothing here bends it: the run already happened, somewhere
 * else, and what this control does is read its report — in the reader's own
 * browser, with no upload, no write to the node and no redeploy.
 *
 * It exists because the only other way a verdict reached this screen was
 * `COHORT_VERIFY_REPORT_PATH` / `_URL` in the chart, which means the container has
 * to be redeployed between the session ending and the screen saying anything. On
 * camera that put "No verify run yet" on the Receipts screen of a film whose whole
 * claim is *verify it yourself*. Those two settings stay, for an operator who
 * wants a stand that always shows the same verdict; this is the path the film and
 * a person actually take.
 *
 * ## Why it may refuse
 *
 * A verdict is about one bundle. A report this screen accepted without checking
 * could put somebody else's VERIFIED over this node's receipts, which is a worse
 * failure than the empty state it replaces — so `matchReport` checks the two
 * facts the browser can honestly check, the session id and the organizations the
 * run anchored, and a report that fails either is refused with the line that says
 * which. The refusal is on the frame, never in a console.
 */
export function LoadReport({
  session,
  loaded,
  onLoad,
  onClear,
  className,
}: {
  /** The session this node is serving, which a report has to be a verdict over. */
  session: SessionUnderVerify;
  /** Whether a report is on screen already, which is what makes clearing it an option. */
  loaded: boolean;
  /**
   * The JSON this control accepted, handed on as the bytes it read.
   *
   * The raw report rather than the parsed one, because the screen re-matches it
   * against the node on every render (`useLoadedReport`): a tab open across a
   * redeploy is watching a different session, and the verdict has to stop being
   * rendered when it does.
   */
  onLoad: (raw: unknown) => void;
  onClear: () => void;
  className?: string;
}) {
  const copy = product.receipts.load;
  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState('');
  const [refused, setRefused] = useState<string | null>(null);
  const urlField = useId();

  function accept(raw: unknown): void {
    const match = matchReport(raw, session);
    if ('refused' in match) {
      setRefused(refusalOf(match.refused));
      return;
    }
    setRefused(null);
    setOpen(false);
    onLoad(raw);
  }

  async function fromFile(picker: HTMLInputElement): Promise<void> {
    const file = picker.files?.[0];
    /* The picker is cleared whatever comes of it, so the same file can be chosen
       again: a refusal a reader fixes on the node's side — a bundle that was not
       published yet — would otherwise fire no `change` event the second time. */
    picker.value = '';
    if (file === undefined) return;
    try {
      accept(JSON.parse(await file.text()));
    } catch {
      // A file that is not JSON is not a report, and says so in the same line a
      // report with no verdict does: both are "that is not what this reads".
      setRefused(refusalOf({ reason: 'not-a-report' }));
    }
  }

  async function fromUrl(): Promise<void> {
    if (url.trim() === '') return;
    try {
      const response = await fetch(url, { headers: { accept: 'application/json' }, cache: 'no-store' });
      if (!response.ok) {
        setRefused(fill(copy.unreadable, { reason: `HTTP ${response.status}` }));
        return;
      }
      accept(await response.json());
    } catch (cause) {
      // Whatever the browser refused — a cross-origin read, a host that is not
      // there, a body that is not JSON — said as the browser said it, because a
      // reader who pasted a URL needs to know which of those it was.
      setRefused(fill(copy.unreadable, { reason: cause instanceof Error ? cause.message : String(cause) }));
    }
  }

  return (
    <div className={cn('relative', className)}>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((shown) => !shown)}
        className={cn(
          'flex h-9 items-center rounded-[0.5625rem] border px-3.5 text-sm font-semibold',
          /* The one thing to do on a screen with no verdict, and an ordinary
             action once there is one: a primary button beside a VERIFIED banner
             would be pulling the eye away from the verdict it just produced. */
          loaded ? 'border-border-strong bg-surface-1' : 'border-primary bg-primary text-primary-foreground',
        )}
      >
        {copy.action}
      </button>
      {open ? (
        <section
          aria-label={copy.title}
          className="absolute right-0 top-11 z-20 w-128 rounded-xl border border-border-strong bg-surface-1 p-5 text-left shadow-lg"
        >
          <h2 className="text-base font-semibold">{copy.title}</h2>
          <p className="mt-1.5 text-sm text-muted-foreground">{copy.note}</p>

          <label className="mt-4 block text-sm font-semibold">
            {copy.file}
            <input
              type="file"
              accept="application/json,.json"
              onChange={(event) => void fromFile(event.target)}
              className="mt-1.5 block w-full text-sm font-normal text-muted-foreground file:mr-3 file:h-9 file:cursor-pointer file:rounded-[0.5625rem] file:border file:border-border-strong file:bg-surface-2 file:px-3.5 file:text-sm file:font-semibold file:text-foreground"
            />
          </label>

          <label htmlFor={urlField} className="mt-4 block text-sm font-semibold">
            {copy.url}
          </label>
          <div className="mt-1.5 flex gap-2.5">
            <input
              id={urlField}
              type="url"
              value={url}
              placeholder={copy.urlPlaceholder}
              onChange={(event) => setUrl(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== 'Enter') return;
                event.preventDefault();
                void fromUrl();
              }}
              className="h-9 min-w-0 flex-1 rounded-[0.5625rem] border border-border-strong bg-surface-2 px-3 text-sm"
            />
            <button
              type="button"
              onClick={() => void fromUrl()}
              className="flex h-9 shrink-0 items-center rounded-[0.5625rem] border border-border-strong bg-surface-1 px-3.5 text-sm font-semibold"
            >
              {copy.submit}
            </button>
          </div>

          {refused === null ? null : (
            <p
              role="alert"
              className="mt-4 rounded-[0.5625rem] border border-blocked-border bg-blocked-surface p-3 text-sm text-blocked"
            >
              {refused}
            </p>
          )}

          <div className="mt-4 flex justify-between gap-2.5">
            {loaded ? (
              <button
                type="button"
                onClick={() => {
                  setRefused(null);
                  setOpen(false);
                  onClear();
                }}
                className="flex h-9 items-center rounded-[0.5625rem] border border-border-strong bg-surface-1 px-3.5 text-sm font-semibold"
              >
                {copy.clear}
              </button>
            ) : (
              <span />
            )}
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="flex h-9 items-center rounded-[0.5625rem] border border-border-strong bg-surface-1 px-3.5 text-sm font-semibold"
            >
              {copy.close}
            </button>
          </div>
        </section>
      ) : null}
    </div>
  );
}
