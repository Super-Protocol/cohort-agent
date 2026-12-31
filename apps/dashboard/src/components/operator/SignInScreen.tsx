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
 * Four of them, and a person can act on each: an account with no role needs an
 * officer in the identity provider, an unreachable provider needs nobody at all
 * (it is the node's own connection), a rejected token is the deployment's issuer
 * settings disagreeing with the provider's, and a deployment with no provider at
 * all is not broken — it is the pack flow, which ADR-010 §7.4 keeps. One
 * "sign-in failed" would have sent all four to the same person, who would have
 * been the wrong one three times.
 *
 * `noProvider` is the one that is not an error, and it reads like it: no retry,
 * and the way on is the read-only console this deployment correctly has.
 */
export type SignInState = 'idle' | 'signing' | 'signedOut' | 'noRole' | 'unreachable' | 'rejected' | 'noProvider';

export function SignInScreen({
  organizationName,
  provider,
  state = 'idle',
  verifyHref,
  consoleHref,
  className,
}: {
  organizationName: string;
  /** The provider's display name, as the signed pack names it. */
  provider: string;
  state?: SignInState;
  /** Where the public verify page is. Absent on a deployment that does not serve it. */
  verifyHref?: string;
  /** Where the read-only console is, for a deployment with no provider. */
  consoleHref?: string;
  className?: string;
}) {
  const error =
    state === 'idle' || state === 'signing' || state === 'signedOut' ? undefined : operator.signIn.errors[state];
  const signedOut = state === 'signedOut';

  return (
    <div className={cn('flex h-full min-h-0 flex-col items-center justify-center bg-background p-8', className)}>
      <div className="flex w-full max-w-[34rem] flex-col gap-6">
        <div>
          <p className="text-eyebrow font-semibold uppercase text-faint-foreground">{operator.signIn.eyebrow}</p>
          <h1 className="mt-2 text-[2rem] leading-tight font-semibold tracking-tight">
            {fill(operator.signIn.title, { organization: organizationName })}
          </h1>
          <p className="mt-3 text-base leading-relaxed text-muted-foreground">{operator.signIn.lede}</p>
        </div>

        <section className="rounded-xl border border-border bg-surface-1 p-6" aria-label={operator.signIn.eyebrow}>
          {error === undefined ? (
            <>
              {signedOut ? (
                <>
                  <h2 className="text-base font-semibold">{operator.signIn.signedOutTitle}</h2>
                  <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
                    {fill(operator.signIn.signedOutNote, { provider })}
                  </p>
                  <Action tone="signing" size="lg" className="mt-4 w-full">
                    {operator.signIn.signedOutAction}
                  </Action>
                </>
              ) : (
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
                      : fill(operator.signIn.action, { provider })}
                  </Action>
                  <p className="mt-3 text-sm leading-relaxed text-muted-foreground">
                    {state === 'signing'
                      ? fill(operator.signIn.signingNote, { provider })
                      : fill(operator.signIn.actionNote, { provider })}
                  </p>
                </>
              )}
            </>
          ) : (
            <>
              <h2 className="text-base font-semibold">{fill(error.title, { provider })}</h2>
              <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{fill(error.note, { provider })}</p>
              {/* A deployment with no provider has nowhere to retry to: the way
                  on is the console it correctly serves, which is a link. */}
              {state === 'noProvider' ? (
                consoleHref === undefined ? null : (
                  <ActionLink href={consoleHref} className="mt-4">
                    {error.action}
                  </ActionLink>
                )
              ) : (
                <Action tone="quiet" className="mt-4">
                  {error.action}
                </Action>
              )}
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
