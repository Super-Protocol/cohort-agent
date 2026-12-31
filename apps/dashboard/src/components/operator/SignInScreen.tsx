import { ElsewhereNote } from '@/components/primitives/ElsewhereNote';
import { operator } from '@/copy/operator';
import { product } from '@/copy/product';
import { cn } from '@/lib/cn';
import { fill } from '@/lib/product/compose';
import { Action, ActionLink } from './Action';

/**
 * The one screen in front of the door.
 *
 * Three things are on it and nothing else: what this console is for, the way in,
 * and what a person can still do without going in. The third is not a courtesy —
 * the proofs, the receipts and `verify` are public *by design*, and a login page
 * that implied they were not would be the first screen of the product saying the
 * opposite of what the product is for.
 *
 * ## Why the failures are screens and not a red line
 *
 * Three of them, and a person can act on each: an account with no role needs an
 * officer in the identity provider, an unreachable provider needs nobody at all
 * (it is the node's own connection), and a rejected token is the deployment's
 * issuer settings disagreeing with the provider's. One "sign-in failed" would
 * have sent all three to the same person, who would have been the wrong one
 * twice.
 */
export type SignInState = 'idle' | 'signing' | 'stepUp' | 'noRole' | 'unreachable' | 'rejected';

export function SignInScreen({
  organizationName,
  provider,
  state = 'idle',
  verifyHref,
  className,
}: {
  organizationName: string;
  provider: string;
  state?: SignInState;
  /** Where the public verify page is. Absent on a deployment that does not serve it. */
  verifyHref?: string;
  className?: string;
}) {
  const error =
    state === 'idle' || state === 'signing' || state === 'stepUp' ? undefined : operator.signIn.errors[state];
  const stepUp = state === 'stepUp';

  return (
    <div className={cn('flex h-full min-h-0 flex-col items-center justify-center bg-background p-8', className)}>
      <div className="flex w-full max-w-[34rem] flex-col gap-6">
        <div>
          <p className="text-eyebrow font-semibold uppercase text-faint-foreground">{operator.signIn.eyebrow}</p>
          <h1 className="mt-2 text-[2rem] leading-tight font-semibold tracking-tight">
            {stepUp ? operator.signIn.stepUp.title : fill(operator.signIn.title, { organization: organizationName })}
          </h1>
          <p className="mt-3 text-base leading-relaxed text-muted-foreground">
            {stepUp ? operator.signIn.stepUp.note : operator.signIn.lede}
          </p>
        </div>

        <section className="rounded-xl border border-border bg-surface-1 p-6" aria-label={operator.signIn.eyebrow}>
          {error === undefined ? (
            <>
              <Action
                tone="signing"
                size="lg"
                className="w-full"
                disabled={state === 'signing'}
                aria-busy={state === 'signing' || undefined}
              >
                {state === 'signing'
                  ? fill(operator.signIn.signing, { provider })
                  : fill(stepUp ? operator.signIn.stepUp.action : operator.signIn.action, { provider })}
              </Action>
              <p className="mt-3 text-sm leading-relaxed text-muted-foreground">
                {state === 'signing'
                  ? fill(operator.signIn.signingNote, { provider })
                  : fill(operator.signIn.actionNote, { provider })}
              </p>
            </>
          ) : (
            <>
              <h2 className="text-base font-semibold text-blocked">{fill(error.title, { provider })}</h2>
              <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{fill(error.note, { provider })}</p>
              <Action tone="quiet" className="mt-4">
                {error.action}
              </Action>
            </>
          )}
        </section>

        <ElsewhereNote title={operator.signIn.publicTitle} note={operator.signIn.publicNote} />
        {verifyHref === undefined ? null : (
          <ActionLink href={verifyHref} className="self-start">
            {operator.signIn.publicAction}
          </ActionLink>
        )}
        <p className="text-xs text-muted-foreground">{product.app.syntheticTooltip}</p>
      </div>
    </div>
  );
}
