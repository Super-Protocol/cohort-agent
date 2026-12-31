import { Logger, type Provider } from '@nestjs/common';

import { NODE_CONFIG, type NodeConfig } from '../config/node-config.js';
import { TokenValidator } from './token-validator.js';

/**
 * The one validator of this process, or `null` on a node whose signed pack names
 * no identity provider.
 *
 * One instance rather than one per request because the key set is the thing worth
 * keeping: `jose` caches the issuer's JWKS inside the resolver and re-fetches it
 * when a token arrives with an unknown `kid`, so a validator built per request
 * would fetch the discovery document and the key set on every call to every
 * console route.
 */
export const CONSOLE_TOKEN_VALIDATOR = Symbol('CONSOLE_TOKEN_VALIDATOR');

export const consoleTokenValidatorProvider: Provider = {
  provide: CONSOLE_TOKEN_VALIDATOR,
  inject: [NODE_CONFIG],
  useFactory: (config: NodeConfig): TokenValidator | null => {
    if (config.identityProvider === null) {
      new Logger('ConsoleAuth').log('no trust.identityProvider in the signed pack: the console surface is open');
      return null;
    }
    new Logger('ConsoleAuth').log(
      `the console surface requires a token from ${config.identityProvider.issuer} for ${config.identityProvider.clientId}`,
    );
    return new TokenValidator(config.identityProvider);
  },
};
