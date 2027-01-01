import { Module } from '@nestjs/common';

import { AgentModule } from './agent/agent.module.js';
import { CohortDriverService } from './agent/cohort-driver.service.js';
import { ExportScheduleService } from './archive/export-schedule.service.js';
import { StateArchiveService } from './archive/state-archive.service.js';
import { AuthModule } from './auth/auth.module.js';
import { BoundaryModule } from './boundary/boundary.module.js';
import { BoundaryApplyService } from './boundary/boundary-apply.service.js';
import { ConfigModule } from './config/config.module.js';
import { ConsoleController } from './console/console.controller.js';
import { ConsoleService } from './console/console.service.js';
import { ConsoleSessionsService } from './console/console-sessions.service.js';
import { NodeFactsService } from './console/node-facts.service.js';
import { EgressService } from './egress/egress.service.js';
import { AdmittedExchangeStore } from './handshake/admitted-exchange.store.js';
import { InboundHandshakeService } from './handshake/inbound-handshake.service.js';
import { OutboundHandshakeService } from './handshake/outbound-handshake.service.js';
import { HealthController } from './health.controller.js';
import { NodeIdentityService } from './identity/node-identity.service.js';
import { InternalController } from './internal/internal.controller.js';
import { LedgerController } from './internal/ledger.controller.js';
import { ModelRelayController } from './internal/model-relay.controller.js';
import { ReceiptsController } from './internal/receipts.controller.js';
import { PassportService } from './passport/passport.service.js';
import { PassportStore } from './passport/passport.store.js';
import { IdentifierSetProvider } from './psi/identifier-set.provider.js';
import { PsiRunGate } from './psi/psi-run.gate.js';
import { PsiSessionService } from './psi/psi-session.service.js';
import { ReceiptsModule } from './receipts/receipts.module.js';
import { SessionViewService } from './session/session-view.service.js';
import { SettingsModule } from './settings/settings.module.js';
import { SettingsApplyService } from './settings/settings-apply.service.js';
import { SettingsViewService } from './settings/settings-view.service.js';
import { StateModule } from './state/state.module.js';
import { PeersApplyService } from './trust/peers-apply.service.js';
import { RootsImportService } from './trust/roots-import.service.js';
import { TrustModule } from './trust/trust.module.js';

/**
 * The node's root module: handshake orchestration, the boundary engine, the
 * egress gateway, the passport issuer, the PSI party and the local agent. It
 * listens on localhost only and is reachable from the gate alone
 * (architecture 1.1).
 *
 * The order of the modules is the order of the start-up it depends on: the signed
 * pack, then the receipts whose key the identity document publishes, then the
 * outbound trust built from that pack, and then the local agent, which needs the
 * pinned channel that trust builds before it can reach the model (SUP-1248).
 *
 * `CohortDriverService` is last for the same reason: it is what starts the first
 * handshake on a real deployment, and it cannot run before any of the above.
 *
 * `StateArchiveService` and `ExportScheduleService` are providers of this module
 * rather than of `StateModule`, for the reason `SettingsApplyService` and
 * `BoundaryApplyService` are: they are the things that can put a whole boundary
 * and a whole peers list in force out of a file, and a global provider that could
 * do that would be reachable from every module in the node (ADR-010 §3.7).
 *
 * `AuthModule` is second, right after the pack it reads the identity provider out
 * of: it registers the global guard in front of `/internal/console` and
 * `/internal/session` (ADR-010 §1.2), and a guard registered after the routes it
 * guards would be a guard somebody could reorder away.
 *
 * `SettingsModule` comes after the boundary, because generation 0's settings are
 * derived from the pack and every later one is read off the chain the state
 * service loaded; the local agent then reads the endpoint and the sampling
 * numbers in force out of it rather than out of the mounted pack (ADR-010 §5.2).
 *
 * `StateModule` comes after the receipts and before the trust it bounds: it opens
 * the sealed state, loads the generation in force and publishes the ledger
 * (ADR-010 §3), and `BoundaryModule` builds its engine on what it found. Both are
 * global, because which boundary is in force is one answer and it now moves at
 * runtime.
 */
@Module({
  imports: [
    ConfigModule,
    AuthModule,
    ReceiptsModule,
    StateModule,
    BoundaryModule,
    SettingsModule,
    TrustModule,
    AgentModule,
  ],
  controllers: [
    HealthController,
    InternalController,
    ModelRelayController,
    ReceiptsController,
    LedgerController,
    ConsoleController,
  ],
  providers: [
    BoundaryApplyService,
    StateArchiveService,
    ExportScheduleService,
    SettingsApplyService,
    SettingsViewService,
    PeersApplyService,
    RootsImportService,
    NodeIdentityService,
    PassportStore,
    PassportService,
    AdmittedExchangeStore,
    InboundHandshakeService,
    OutboundHandshakeService,
    EgressService,
    IdentifierSetProvider,
    PsiRunGate,
    PsiSessionService,
    CohortDriverService,
    SessionViewService,
    ConsoleService,
    ConsoleSessionsService,
    NodeFactsService,
  ],
  exports: [
    BoundaryModule,
    BoundaryApplyService,
    StateArchiveService,
    ExportScheduleService,
    SettingsModule,
    SettingsApplyService,
    SettingsViewService,
    PeersApplyService,
    RootsImportService,
    NodeIdentityService,
    PassportService,
    PassportStore,
    AdmittedExchangeStore,
    OutboundHandshakeService,
    EgressService,
    IdentifierSetProvider,
    PsiRunGate,
    PsiSessionService,
    CohortDriverService,
    SessionViewService,
    ConsoleService,
    ConsoleSessionsService,
    NodeFactsService,
  ],
})
export class AppModule {}
