'use client';

import { useState } from 'react';

import { VerifyTerminal } from '@/components/verify/VerifyTerminal';
import { product } from '@/copy/product';
import { cn } from '@/lib/cn';
import { ProductUnavailable } from './ProductUnavailable';
import { useLoadedReport } from './useLoadedReport';
import { useProduct } from './useProduct';

/**
 * The verify run, as the CLI printed it.
 *
 * Its own screen rather than a panel, because that is what the form is: a
 * transcript, framed, at a size a camera can read. Every line is the CLI's own,
 * with the mark and the tone it classified the line under — nothing here re-words
 * a line or re-colours one, which is the difference between showing a transcript
 * and showing a picture of one.
 *
 * What it shows by default is the **camera form**: `--json` carries the
 * transcript twice, and `camera` is the one the CLI prints to a terminal — at
 * most 24 lines of 100 characters, enumerations folded whole to the line their
 * step wrote for the set (SUP-1287, SUP-1339). `lines`, every finding with every
 * value in full, is 60-odd lines and runs past a 1080 frame; it is behind the one
 * action on this screen, because a reader who came to copy a digest out of the
 * transcript still has to be able to.
 *
 * The fold itself is never this screen's: `apps/verify` owns it, the BUSL closure
 * keeps that package out of this image (ADR-002), and a report written before the
 * CLI carried `camera` is shown as the long transcript it is, said out loud.
 *
 * Which report it is, is the Receipts screen's answer and not a second one: a
 * reader who loaded a report there and followed the `Raw transcript` link reads
 * that run's transcript, because both screens read the same loaded report
 * (`useLoadedReport`, SUP-1355). The product and the terminal scene of the film
 * therefore show the same text, which is the whole point of the camera form.
 */
export function LiveTranscript({ source }: { source?: string }) {
  const read = useProduct(source);
  const [everyFinding, setEveryFinding] = useState(false);
  const live = read !== null && !('unavailable' in read) ? read.product : null;
  const loaded = useLoadedReport(
    live === null
      ? null
      : {
          sessionId: live.board.header.sessionId,
          participants: live.participants,
          startedAt: live.bundleStartedAt,
        },
  );

  if (read === null) return <ProductUnavailable reason="loading" />;
  if ('unavailable' in read) return <ProductUnavailable reason={read.unavailable} />;

  const verify = loaded.report ?? read.product.verify;
  if (verify === undefined) {
    return (
      <div className="canvas-plane flex h-full min-h-dvh items-center justify-center p-10">
        <section className="max-w-128 rounded-xl border border-dashed border-border-strong bg-surface-2 p-8 text-center">
          <p className="text-[1.75rem] leading-tight font-semibold tracking-tight">{product.receipts.noRun}</p>
          <p className="mt-3 text-base text-muted-foreground">{product.receipts.noRunNote}</p>
        </section>
      </div>
    );
  }

  const form = product.receipts.transcriptForm;
  // An older report has one transcript and it is the long one, so there is nothing to switch
  // between: the screen names what it is showing instead of offering a form it was not given.
  const showing = verify.cameraForm && everyFinding ? verify.everyFinding : verify.transcript;
  const note = verify.cameraForm ? (everyFinding ? form.everyFindingNote : form.cameraNote) : form.noCameraForm;

  return (
    <div className="canvas-plane flex min-h-dvh flex-col gap-5 p-10">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <a href="/receipts" className="text-sm font-semibold text-muted-foreground">
            {product.receipts.title}
          </a>
          <p className="mt-1 text-sm text-muted-foreground">{note}</p>
        </div>
        {verify.cameraForm ? (
          <button
            type="button"
            aria-pressed={everyFinding}
            onClick={() => setEveryFinding((shown) => !shown)}
            className={cn(
              'flex h-9 shrink-0 items-center rounded-[0.5625rem] border px-3.5 text-sm font-semibold',
              everyFinding ? 'border-primary bg-primary text-primary-foreground' : 'border-border-strong bg-surface-1',
            )}
          >
            {form.everyFinding}
          </button>
        ) : null}
      </div>
      <VerifyTerminal status="done" lines={showing} bundlePath={verify.bundlePath} className="min-h-0 flex-1" />
    </div>
  );
}
