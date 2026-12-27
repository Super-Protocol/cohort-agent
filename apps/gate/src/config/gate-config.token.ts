import type { GateConfig } from './gate-config.js';

/** Injection token for the configuration loaded once at bootstrap. */
export const GATE_CONFIG = Symbol('GATE_CONFIG');

export type { GateConfig };
