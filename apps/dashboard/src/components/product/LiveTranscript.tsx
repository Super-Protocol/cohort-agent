'use client';

import { VerifyTerminal } from '@/components/verify/VerifyTerminal';
import { product } from '@/copy/product';
import { ProductUnavailable } from './ProductUnavailable';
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
 * `--json` carries the verbose form, every finding with every value in full
 * (`renderJson` in `apps/verify`), so this is the long transcript rather than the
 * 24-line camera abridgement the CLI prints to a terminal (SUP-1287).
 */
export function LiveTranscript({ source }: { source?: string }) {
  const read = useProduct(source);

  if (read === null) return <ProductUnavailable reason="loading" />;
  if ('unavailable' in read) return <ProductUnavailable reason={read.unavailable} />;

  const { verify } = read.product;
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

  return (
    <div className="canvas-plane flex min-h-dvh flex-col gap-5 p-10">
      <a href="/receipts" className="text-sm font-semibold text-muted-foreground">
        {product.receipts.title}
      </a>
      <VerifyTerminal
        status="done"
        lines={verify.transcript}
        bundlePath={verify.bundlePath}
        className="min-h-0 flex-1"
      />
    </div>
  );
}
