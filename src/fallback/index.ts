/**
 * Model Fallback Module -- Feature 50
 *
 * Automatic model degradation when the primary model is rate-limited or unavailable.
 *
 * @example
 * ```typescript
 * import {
 *   ModelAvailabilityService,
 *   FallbackHandler,
 *   createFallbackHandler,
 * } from './fallback';
 *
 * const availabilityService = new ModelAvailabilityService();
 * const handler = createFallbackHandler(
 *   'claude-3-5-sonnet',
 *   { chain: [{ model: 'claude-3-haiku', isLastResort: true }] },
 *   availabilityService,
 *   (event) => console.log('Fallback:', event),
 * );
 *
 * // On error:
 * const result = handler.handleError(error, currentModel);
 * if (result.success && result.newModel) {
 *   // Switch to new model
 * }
 * ```
 */

export type {
  ModelId,
  ModelHealthStatus,
  HealthState,
  TerminalUnavailabilityReason,
  TurnUnavailabilityReason,
  UnavailabilityReason,
  ModelAvailabilitySnapshot,
  ModelSelectionResult,
  FallbackChainEntry,
  FallbackConfig,
  FallbackTriggerReason,
  ModelFallbackEvent,
  FallbackIntent,
  FallbackAction,
} from './types';

export {
  ModelAvailabilityService,
  getModelAvailabilityService,
  resetModelAvailabilityService,
} from './modelAvailabilityService';

export {
  FallbackHandler,
  createFallbackHandler,
  shouldTriggerFallback,
  type FallbackHandlerConfig,
  type FallbackDecision,
  type FallbackResult,
} from './fallbackHandler';
