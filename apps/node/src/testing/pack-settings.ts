import type { NodeConfig } from '../config/node-config.js';
import { PACK_SETTINGS_ONLY, SettingsService } from '../settings/settings.service.js';

/**
 * The settings of a deployment that applies nothing: the pack's own, always.
 *
 * What every unit spec that builds a service by hand needs. The settings in force
 * on a node with no state volume are derived from the signed pack and never move
 * (ADR-010 §7.4), so there is nothing to stand in for — this is the real service
 * over a state source that holds no applied document, and a spec driving the
 * model client through it is driving the same code path a laboratory runs.
 */
export function packSettings(config: NodeConfig): SettingsService {
  return new SettingsService(config, PACK_SETTINGS_ONLY);
}
