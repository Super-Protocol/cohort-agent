import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
const here = dirname(fileURLToPath(import.meta.url));

/**
 * The Clinic's own Keycloak realm, in a throwaway container (SUP-1379
 * acceptance, SUP-1378's realm).
 *
 * The realm document is the one DevOps exported from the recording cloud and is
 * committed beside this file; what the suite adds to it is a client secret and
 * three users, because a publishable export carries neither. Everything that
 * decides whether the node and the realm agree — PKCE S256 required, the audience
 * mapper, the flat `roles` claim, `basic` for `auth_time` — is the realm's own.
 *
 * Why a container at all, when `startIdentityProvider` already runs the code flow:
 * that fixture is this repository's reading of OpenID Connect, and a reading is
 * exactly what cannot be trusted here. Keycloak spells `iss` with the hostname it
 * was started with, puts `aud: account` on a token unless a mapper says otherwise,
 * carries three realm roles nobody asked for, and requires a client scope before
 * it will emit `auth_time` — four facts that have each cost a deployment an hour
 * somewhere, and none of which a fixture would have reproduced.
 *
 * `start-dev` with `--hostname` fixed, and not `start`: production mode needs a
 * database and a certificate for an issuer no browser here will check. The one
 * thing production mode changes that this suite depends on is that `iss` does not
 * follow the request's `Host` header, which `--hostname` fixes on its own
 * (ADR-010 §6).
 */
export interface Keycloak {
  /** The issuer, as the realm spells it in its own tokens. */
  readonly issuer: string;
  readonly clientId: string;
  readonly clientSecret: string;
  /** Username and password per role, as the suite created them. */
  readonly users: Readonly<Record<'officer' | 'operator' | 'viewer', { username: string; password: string }>>;
  close(): Promise<void>;
}

/**
 * The version the realm was exported from.
 *
 * `26.1.2`, which is `keycloakVersion` in the committed export and the image the
 * recording deployments run (SUP-1378 reuses the Latica stand's digest). It is
 * pinned to the minor and not floated: Keycloak 26.0 refuses this very document
 * — `verifiableCredentialsEnabled` is a field it has never heard of — which is
 * the sort of thing a suite should find out here rather than on a stand.
 */
export const KEYCLOAK_IMAGE = 'quay.io/keycloak/keycloak:26.1';

/**
 * Whether this machine can run the suite at all.
 *
 * The suite is opt-in (`COHORT_KEYCLOAK_E2E=1`) because it pulls a 450 MB image
 * and takes about a minute to become ready, which is not what every pull request
 * should pay for. It skips loudly rather than passing quietly: a suite that
 * reported success without having started a provider would be exactly the stub
 * that looks like a verdict `CONTRIBUTING.md` forbids.
 */
export function keycloakRequested(): boolean {
  return process.env.COHORT_KEYCLOAK_E2E === '1';
}

export async function startKeycloak(options: {
  port: number;
  /**
   * The origin the console will be served on, which the realm has to accept as a
   * redirect URI.
   *
   * Registered exactly, and that is the realm's own rule rather than this
   * suite's: Keycloak matches a redirect URI as a literal with an optional
   * trailing wildcard on the **path**, so the loopback entry the recording realms
   * carry for local work — a wildcard where the port goes — matches no port at
   * all and answers `Invalid parameter: redirect_uri`. Worth knowing before
   * stage 3 turns those entries off (SUP-1378).
   */
  consoleOrigin: string;
}): Promise<Keycloak> {
  const clientSecret = 'suite-only-not-a-deployment-secret';
  /* Twelve characters at least and not the username: the realm's own password
     policy (`length(12) and notUsername`), which the import enforces. A shorter
     one fails the whole realm import with `invalidPasswordMinLengthMessage` and
     nothing else. */
  const users = {
    officer: { username: 'officer', password: 'suite-officer-password' },
    operator: { username: 'operator', password: 'suite-operator-password' },
    viewer: { username: 'viewer', password: 'suite-viewer-password' },
  } as const;

  const issuer = `http://127.0.0.1:${options.port}/realms/clinic`;
  const realm = JSON.parse(readFileSync(resolve(here, 'realm-clinic.json'), 'utf8')) as {
    clients: {
      clientId: string;
      secret?: string;
      redirectUris?: string[];
      webOrigins?: string[];
      attributes?: Record<string, string>;
    }[];
    users?: unknown[];
  };
  const client = realm.clients.find((candidate) => candidate.clientId === 'cohort-agent');
  if (client === undefined) throw new Error('the committed realm has no cohort-agent client');
  client.secret = clientSecret;
  client.redirectUris = [`${options.consoleOrigin}/*`];
  client.webOrigins = [options.consoleOrigin];
  /* RP-initiated logout is validated against its own list, which the realm sets
     and which the loopback entries in it do not satisfy for the same reason the
     redirect URIs do not. The committed realm carries the board hostname there,
     so a deployed console's sign-out works; a suite on a loopback port has to say
     so itself. */
  client.attributes = { ...client.attributes, 'post.logout.redirect.uris': `${options.consoleOrigin}/*` };
  /* A complete profile, which the realm's user profile requires: an account
     missing an e-mail, a first name or a last name is sent to Keycloak's
     `VERIFY_PROFILE` required action after the password and never reaches the
     redirect — a sign-in that looks like a hang rather than a refusal. */
  realm.users = Object.entries(users).map(([role, account]) => ({
    username: account.username,
    enabled: true,
    email: `${account.username}@clinic.example`,
    emailVerified: true,
    firstName: role,
    lastName: 'of the Clinic',
    credentials: [{ type: 'password', value: account.password, temporary: false }],
    realmRoles: [role],
  }));

  const directory = mkdtempSync(join(tmpdir(), 'cohort-keycloak-'));
  writeFileSync(join(directory, 'realm-clinic.json'), JSON.stringify(realm), 'utf8');

  const { stdout } = await run('docker', [
    'run',
    '--detach',
    '--rm',
    '--publish',
    `127.0.0.1:${options.port}:8080`,
    '--env',
    'KC_BOOTSTRAP_ADMIN_USERNAME=admin',
    '--env',
    'KC_BOOTSTRAP_ADMIN_PASSWORD=admin',
    '--volume',
    `${directory}:/opt/keycloak/data/import:ro`,
    KEYCLOAK_IMAGE,
    'start-dev',
    '--import-realm',
    `--hostname=http://127.0.0.1:${options.port}`,
  ]);
  const container = stdout.trim();

  try {
    await waitForIssuer(issuer);
  } catch (cause) {
    const logs = await run('docker', ['logs', container]).catch(() => ({ stdout: '', stderr: '' }));
    await run('docker', ['kill', container]).catch(() => undefined);
    throw new Error(`Keycloak did not come up:\n${logs.stdout}\n${logs.stderr}`, { cause });
  }

  return {
    issuer,
    clientId: 'cohort-agent',
    clientSecret,
    users,
    async close(): Promise<void> {
      await run('docker', ['kill', container]).catch(() => undefined);
    },
  };
}

/** Ready is the realm's own discovery document answering, not the container running. */
async function waitForIssuer(issuer: string): Promise<void> {
  const deadline = Date.now() + 180_000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${issuer}/.well-known/openid-configuration`, {
        signal: AbortSignal.timeout(2_000),
      });
      if (response.ok) {
        const document = (await response.json()) as { issuer?: unknown };
        if (document.issuer === issuer) return;
        throw new Error(`the realm names itself ${String(document.issuer)}, not ${issuer}`);
      }
    } catch {
      // Not serving the realm yet.
    }
    await new Promise((done) => setTimeout(done, 1_000));
  }
  throw new Error(`${issuer} did not answer within 180s`);
}
