import { Global, Module } from '@nestjs/common';

import { BoundaryService } from './boundary.service.js';

/**
 * The boundary in force, and the one way to move it.
 *
 * `@Global`, like the receipts and the applied state, and for the same reason:
 * the handshake, the passport issuer, the egress gateway, the console and the
 * local agent all read **which set is in force** — its meaning hash, the key that
 * signed it, the attribute classes it declares — and a second instance of this
 * would be a second answer to that question. Since ADR-010 §2.2 the answer moves
 * at runtime, which is exactly when two answers start to differ.
 *
 * It was a provider of `AppModule` until then. The local agent reaching for the
 * classes the set in force declares (§5.3) is what made the scope wrong: the agent
 * lives in its own module, and giving that module its own `BoundaryService` would
 * have given the Clinic's prompts a boundary nothing evaluates.
 *
 * `BoundaryApplyService` is deliberately **not** here. It is the one thing that
 * moves the boundary and the console controller is its only caller, so it stays a
 * provider of `AppModule` beside the agreement store it closes — a global
 * provider that can swap the engine would be reachable from every module in the
 * node, which is a wider surface than the one route that needs it.
 */
@Global()
@Module({
  providers: [BoundaryService],
  exports: [BoundaryService],
})
export class BoundaryModule {}
