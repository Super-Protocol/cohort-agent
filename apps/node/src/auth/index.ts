export { AuthModule } from './auth.module.js';
export { actorOf, CONSOLE_ACTOR, type ConsoleActor } from './console-actor.js';
export { ConsoleAuthGuard } from './console-auth.guard.js';
export { PublicOnLoopback, RequiresRole } from './require-role.decorator.js';
export {
  authenticationIsFresh,
  CLOCK_SKEW_SECONDS,
  type IdentityProviderAttestor,
  type IdentityProviderEvidence,
  OFFICER_AUTH_MAX_AGE_MS,
  PROVIDER_ATTESTATION_MAX_AGE_MS,
  type ProviderAttestation,
  ProviderUnattested,
  TOKEN_REFUSALS,
  type TokenRefusal,
  TokenValidator,
  type TokenVerdict,
} from './token-validator.js';
export { CONSOLE_TOKEN_VALIDATOR, consoleTokenValidatorProvider } from './token-validator.provider.js';
