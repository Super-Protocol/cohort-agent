import { ElsewhereNote } from '@/components/primitives/ElsewhereNote';
import { operator } from '@/copy/operator';
import { product } from '@/copy/product';
import { cn } from '@/lib/cn';
import { fill } from '@/lib/product/compose';
import type { PublicProofs } from '@/lib/public-proofs';
import { Action, ActionLink, type ActionProps } from './Action';

/**
 * The one screen in front of the door.
 *
 * Three things are on it and nothing else: what this console is for, the way in,
 * and what a person can still do without going in. The third is not a courtesy —
 * the receipts, the ledger and the identity document are public *by design*, and a
 * login page that implied they were not would be the first screen of the product
 * saying the opposite of what the product is for.
 *
 * It says *where* they are too, because they are not here: the board is a console
 * and the door is in front of all of it, so the proofs a signed-out reader is
 * offered are the node's own, on the node's own hostname (`publicProofs`). The
 * first version of this screen offered them at `/receipts` on the board, which is
 * a redirect to this page (SUP-1418).
 *
 * ## Why the failures are screens and not a red line
 *
 * Five of them, and a person can act on each: an account with no role needs an
 * officer in the identity provider, an unreachable provider needs nobody at all
 * (it is the node's own connection), a rejected token is the deployment's issuer
 * settings disagreeing with the provider's, a provider whose own deployment is
 * not the approved version needs an officer to approve it or to put the approved
 * one back (SUP-1422), and a deployment with no provider at all is not broken —
 * it is the pack flow, which ADR-010 §7.4 keeps. One "sign-in failed" would have
 * sent all five to the same person, who would have been the wrong one four
 * times.
 *
 * `providerUnattested` is the one that is not about this person's token at all:
 * the node refuses every token, because it will read no key from a Keycloak whose
 * own deployment nobody approved. It still retries to the same door, because the
 * moment the approved version is back it is the right one.
 *
 * `noProvider` is the one that is not an error, and it reads like it: no retry,
 * and the way on is the read-only console this deployment correctly has.
 */
export type SignInState =
  | 'idle'
  | 'signing'
  | 'signedOut'
  | 'noRole'
  | 'unreachable'
  | 'rejected'
  | 'providerUnattested'
  | 'noProvider';

export function SignInScreen({
  organizationName,
  provider,
  state = 'idle',
  signInHref,
  publicProofs,
  consoleHref,
  className,
}: {
  organizationName: string;
  /** The provider's display name, as the signed pack names it. */
  provider: string;
  state?: SignInState;
  /**
   * Where the way in is — `/auth/login`, which redirects to the provider.
   *
   * A link and not a handler, because the authorization request is built on the
   * server: the `state`, the `nonce` and the PKCE verifier are kept there, and a
   * browser that composed the URL itself would be a browser holding half of the
   * exchange (ADR-010 §1.1). Absent in the stories, where the screen is a screen
   * and not a door, and absent on a deployment with no provider, where there is
   * nothing to link to.
   */
  signInHref?: string;
  /**
   * Where the node publishes what needs no sign-in, and on which hostname.
   *
   * **Not a path on this origin**, which is the whole of SUP-1418: every page of
   * the board is behind the door, `/receipts` included, so the button that
   * offered the receipts to a signed-out reader sent them back to this screen —
   * on the one screen whose job is to say what this product does not hide. What
   * is public is the node's own surface, on the hostname its signed pack names
   * (`lib/public-proofs.ts`).
   *
   * One value carrying both halves, because a link with no hostname to name and
   * a hostname with nothing to link to are not states this screen has: the note
   * under the button says where the reader is being sent, and a button that did
   * not say would be the same omission in a shorter sentence.
   *
   * Absent while the gate has not answered — a hostname this page could not read
   * is a place it cannot send anybody, and then it draws no button at all, which
   * is the rule of SUP-1344.
   */
  publicProofs?: PublicProofs;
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
                  <SignIn href={signInHref} tone="signing" size="lg" className="mt-4 w-full">
                    {operator.signIn.signedOutAction}
                  </SignIn>
                </>
              ) : (
                <>
                  <SignIn
                    href={state === 'signing' ? undefined : signInHref}
                    tone="signing"
                    size="lg"
                    className="w-full"
                    disabled={state === 'signing'}
                    aria-busy={state === 'signing' || undefined}
                  >
                    {state === 'signing'
                      ? fill(operator.signIn.signing, { provider })
                      : fill(operator.signIn.action, { provider })}
                  </SignIn>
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
                /* Every one of the four is "try this again", and trying it again
                   is the same door: a provider that was unreachable may be up, a
                   token the node rejected is re-issued by signing in once more,
                   and a provider running the approved version again is accepted
                   on the next read of its keys. */
                <SignIn href={signInHref} tone="quiet" className="mt-4">
                  {error.action}
                </SignIn>
              )}
            </>
          )}
        </section>

        <ElsewhereNote title={operator.signIn.publicTitle} note={operator.signIn.publicNote} />
        {publicProofs === undefined ? null : (
          <div className="flex flex-col items-start gap-2">
            <ActionLink href={publicProofs.href}>{operator.signIn.publicAction}</ActionLink>
            <p className="text-sm leading-relaxed text-muted-foreground">
              {fill(operator.signIn.publicActionNote, { hostname: publicProofs.hostname })}
            </p>
          </div>
        )}
        <p className="text-xs text-muted-foreground">{product.app.syntheticTooltip}</p>
      </div>
    </div>
  );
}

/**
 * The way in, as a link where there is one and as the same shape where there is
 * not.
 *
 * One component so that the sign-in button looks identical in the deployment and
 * in the story that checks its contrast: a story has no server to redirect it, and
 * a button that changed shape when it became a link would be a design checked in
 * one state and shipped in the other.
 */
function SignIn({
  href,
  children,
  tone,
  size,
  className,
  disabled,
  'aria-busy': busy,
}: {
  href?: string;
  children: React.ReactNode;
  tone?: ActionProps['tone'];
  size?: ActionProps['size'];
  className?: string;
  disabled?: boolean;
  'aria-busy'?: boolean | undefined;
}): React.ReactElement {
  if (href === undefined) {
    return (
      <Action tone={tone} size={size} className={className} disabled={disabled} aria-busy={busy}>
        {children}
      </Action>
    );
  }
  return (
    <ActionLink href={href} tone={tone} size={size} className={className}>
      {children}
    </ActionLink>
  );
}
