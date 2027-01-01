import { SignInScreen, type SignInState } from '@/components/operator/SignInScreen';
import { publicProofsOf } from '@/lib/public-proofs';
import { loadDashboardConfig } from '@/server/config';
import { readIdentityProvider } from '@/server/oidc';
import { readOrganizationIdentity } from '@/server/organization';

/**
 * The one screen in front of the door (ADR-010 §1.5, SUP-1389's design).
 *
 * A server component, because what it has to say is read on the server: which
 * provider this organization authorizes through comes from the node's signed pack
 * (`GET /internal/console/identity-provider`), and so does the organization's own
 * display name. Nothing on it is a guess, and nothing on it is a token.
 *
 * The five failure screens are states this page is navigated to with, by the
 * routes that found them: `/auth/login` and `/auth/callback` redirect here with
 * `?state=` when the provider could not be reached or its answer did not verify,
 * and `/auth/logout` with `signedOut`. A deployment whose pack names no provider
 * reaches `noProvider` without any of that — it is simply what the node answered.
 */
export const dynamic = 'force-dynamic';

const STATES: readonly SignInState[] = [
  'idle',
  'signing',
  'signedOut',
  'noRole',
  'unreachable',
  'rejected',
  'providerUnattested',
  'noProvider',
];

export default async function SignInPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const config = loadDashboardConfig();
  const parameters = await searchParams;

  const provider = await readIdentityProvider(config).catch(() => null);
  /* The gate's public status page, read once for both halves: what to call this
     organization, and the hostname its node attests on — which is where the
     documents that need no sign-in are served, and therefore where the public
     button goes (SUP-1418). A gate that has not answered leaves the screen with
     no hostname to name, and it draws no button. */
  const identity = await readOrganizationIdentity(config);
  const organizationName = identity?.displayName ?? 'this organization';
  const requested = first(parameters.state);
  const next = pathWithin(first(parameters.next));

  // The node's answer outranks the query string: a deployment with no provider
  // cannot be sent to a sign-in it does not have, whatever a link says.
  const state: SignInState =
    provider === null ? 'noProvider' : STATES.includes(requested as SignInState) ? (requested as SignInState) : 'idle';

  return (
    <div className="h-dvh min-h-dvh">
      <SignInScreen
        organizationName={organizationName}
        provider={provider?.displayName ?? 'an identity provider'}
        state={state}
        {...(provider === null
          ? { consoleHref: '/console' }
          : { signInHref: `/auth/login?next=${encodeURIComponent(next)}` })}
        {...(identity === null ? {} : { publicProofs: publicProofsOf(identity.hostname) })}
      />
    </div>
  );
}

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/** A path on this origin, or `/`. The same rule `/auth/login` applies to it. */
function pathWithin(candidate: string | undefined): string {
  if (candidate === undefined || !candidate.startsWith('/') || candidate.startsWith('//')) return '/';
  return candidate;
}
