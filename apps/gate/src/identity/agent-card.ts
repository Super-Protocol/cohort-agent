import { A2A_PROTOCOL_VERSION } from '@cohort-agent/schemas';

import type { GateConfig } from '../config/gate-config.js';

/**
 * The A2A Agent Card, served unauthenticated at `/.well-known/agent-card.json`.
 *
 * JSON-RPC over HTTPS and nothing else: a gRPC transport would bypass the client's `fetchImpl`
 * and with it the pinned channel every request has to travel over (ADR-001 item 1).
 */
export interface AgentCard {
  protocolVersion: string;
  name: string;
  description: string;
  url: string;
  preferredTransport: 'JSONRPC';
  version: string;
  capabilities: { streaming: boolean; pushNotifications: boolean; stateTransitionHistory: boolean };
  defaultInputModes: string[];
  defaultOutputModes: string[];
  skills: { id: string; name: string; description: string; tags: string[] }[];
  /** Where a caller starts: the handshake this node admits nothing without. */
  securitySchemes: Record<string, { type: 'mutualTLS' | 'http'; description: string }>;
}

export function buildAgentCard(config: GateConfig, version: string): AgentCard {
  return {
    protocolVersion: A2A_PROTOCOL_VERSION,
    name: 'Cohort Agent',
    description:
      'Verifies a peer’s Deployment Evidence over a pinned channel in both directions before any data is exchanged.',
    url: `https://${config.hostname}/a2a`,
    preferredTransport: 'JSONRPC',
    version,
    capabilities: { streaming: false, pushNotifications: false, stateTransitionHistory: false },
    defaultInputModes: ['application/json'],
    defaultOutputModes: ['application/json'],
    skills: [
      {
        id: 'cohort-feasibility',
        name: 'Cohort feasibility',
        description: 'Answers cohort feasibility questions as a range, never as records.',
        tags: ['clinical', 'privacy-preserving'],
      },
    ],
    securitySchemes: {
      'cohort-handshake': {
        type: 'http',
        description:
          'POST /a2a/handshake/hello then /a2a/handshake/prove. The callee verifies the caller’s Deployment Evidence and a proof of possession of the key its identity document lists before any request reaches the node.',
      },
    },
  };
}
