/**
 * Fallback Handler -- Feature 50
 *
 * Handles model fallback logic when the primary model encounters errors.
 * Integrates with the retry system and ModelAvailabilityService.
 *
 * Design references:
 * - Gemini CLI: handleFallback in packages/core/src/fallback/
 */

import type {
  ModelId,
  FallbackChainEntry,
  FallbackConfig,
  FallbackTriggerReason,
  ModelFallbackEvent,
} from './types';
import { ModelAvailabilityService } from './modelAvailabilityService';
import { RateLimitError, NetworkError, LLMError } from '../errors';
import { getLogger } from '../logger';

function log() {
  return getLogger().child('FallbackHandler');
}

// ============================================================================
// Fallback Decision
// ============================================================================

/**
 * Result of evaluating whether fallback should occur.
 */
export interface FallbackDecision {
  /** Whether fallback should be triggered */
  shouldFallback: boolean;
  /** Reason for fallback, if triggered */
  reason?: FallbackTriggerReason;
  /** Whether this is a terminal failure (quota exhausted) */
  isTerminal?: boolean;
}

/**
 * Result of handling a fallback.
 */
export interface FallbackResult {
  /** Whether fallback was successful */
  success: boolean;
  /** The new model to use, if fallback succeeded */
  newModel?: ModelId;
  /** Event to emit for user notification */
  event?: ModelFallbackEvent;
  /** Error if fallback failed */
  error?: string;
}

// ============================================================================
// Error Classification for Fallback
// ============================================================================

/**
 * Determine if an error should trigger model fallback.
 *
 * Fallback triggers:
 * - RateLimitError (429): Switch to next model, mark as terminal (quota)
 * - NetworkError (503): Switch to next model, mark as sticky_retry
 *
 * No fallback:
 * - ContextWindowExceededError: Model-specific, not provider-level
 * - ModelNotFoundError: Model doesn't exist
 * - ContentFilterError: Request-level, not model-level
 */
export function shouldTriggerFallback(error: unknown): FallbackDecision {
  if (error instanceof RateLimitError) {
    // Rate limit could be quota (terminal) or temporary (sticky_retry)
    // We treat all rate limits as terminal for safety, but allow retry on turn boundary
    return {
      shouldFallback: true,
      reason: 'rate_limit',
      isTerminal: true,
    };
  }

  if (error instanceof NetworkError) {
    // Network errors are transient
    return {
      shouldFallback: true,
      reason: 'network',
      isTerminal: false,
    };
  }

  // Check for capacity errors in generic LLMError
  if (error instanceof LLMError) {
    const msg = error.message.toLowerCase();
    if (msg.includes('capacity') || msg.includes('overloaded')) {
      return {
        shouldFallback: true,
        reason: 'capacity',
        isTerminal: false,
      };
    }
  }

  // Check string patterns for unclassified errors
  if (error instanceof Error) {
    const msg = error.message.toLowerCase();
    if (msg.includes('429') || msg.includes('rate limit')) {
      return {
        shouldFallback: true,
        reason: 'rate_limit',
        isTerminal: true,
      };
    }
    if (msg.includes('503') || msg.includes('capacity') || msg.includes('overloaded')) {
      return {
        shouldFallback: true,
        reason: 'capacity',
        isTerminal: false,
      };
    }
  }

  return { shouldFallback: false };
}

// ============================================================================
// Fallback Handler
// ============================================================================

/**
 * Configuration for the fallback handler.
 */
export interface FallbackHandlerConfig {
  /** Fallback configuration from agent-core.json */
  fallbackConfig?: FallbackConfig;
  /** The primary model (from provider or config) */
  primaryModel: ModelId;
  /** Model availability service instance */
  availabilityService: ModelAvailabilityService;
  /** Callback to emit events */
  emitEvent?: (event: ModelFallbackEvent) => void;
}

/**
 * Handler for model fallback logic.
 */
export class FallbackHandler {
  private readonly config: FallbackHandlerConfig;
  private readonly availabilityService: ModelAvailabilityService;
  private readonly chain: FallbackChainEntry[];
  private readonly enabled: boolean;
  private readonly notifyUser: boolean;

  constructor(config: FallbackHandlerConfig) {
    this.config = config;
    this.availabilityService = config.availabilityService;
    this.enabled = config.fallbackConfig?.enabled ?? true;
    this.notifyUser = config.fallbackConfig?.notifyUser ?? true;

    // Build the fallback chain
    // If chain is provided in config, use it
    // Otherwise, use just the primary model (no fallback)
    if (config.fallbackConfig?.chain && config.fallbackConfig.chain.length > 0) {
      this.chain = config.fallbackConfig.chain;
    } else {
      // No fallback chain configured, just use primary model
      this.chain = [{ model: config.primaryModel }];
    }
  }

  /**
   * Get the current model to use (first available in chain).
   */
  getCurrentModel(): ModelId {
    const result = this.availabilityService.selectFirstAvailable(
      this.chain.map((e) => e.model),
    );
    return result.selectedModel ?? this.config.primaryModel;
  }

  /**
   * Handle an error and potentially trigger fallback.
   *
   * @param error The error that occurred
   * @param currentModel The model that was being used when the error occurred
   * @returns FallbackResult indicating what to do next
   */
  handleError(error: unknown, currentModel: ModelId): FallbackResult {
    if (!this.enabled) {
      log().debug('Fallback disabled, not handling error');
      return { success: false, error: 'Fallback is disabled' };
    }

    const decision = shouldTriggerFallback(error);
    if (!decision.shouldFallback) {
      log().debug('Error does not trigger fallback', {
        error: error instanceof Error ? error.message : String(error),
      });
      return { success: false, error: 'Error does not trigger fallback' };
    }

    // Mark the current model based on error type
    if (decision.isTerminal) {
      this.availabilityService.markTerminal(currentModel, 'quota');
    } else {
      this.availabilityService.markRetryOncePerTurn(currentModel);
    }

    // Find the next available model
    const models = this.chain.map((e) => e.model);
    const selection = this.availabilityService.selectFirstAvailable(models);

    if (!selection.selectedModel) {
      log().warn('No available models in fallback chain', {
        skipped: selection.skipped,
      });
      return {
        success: false,
        error: 'No available models in fallback chain',
      };
    }

    // Check if we're actually switching models
    if (selection.selectedModel === currentModel) {
      // Same model selected (sticky retry), consume the attempt
      this.availabilityService.consumeStickyAttempt(currentModel);
      log().info('Retrying same model (sticky retry)', { model: currentModel });
      return {
        success: true,
        newModel: currentModel,
      };
    }

    // Find the chain entry for the new model
    const newEntry = this.chain.find((e) => e.model === selection.selectedModel);
    const chainPosition = this.chain.findIndex((e) => e.model === selection.selectedModel);

    // Create the fallback event
    const event: ModelFallbackEvent = {
      originalModel: currentModel,
      fallbackModel: selection.selectedModel,
      reason: decision.reason ?? 'unknown',
      errorMessage: error instanceof Error ? error.message : undefined,
      chainPosition,
      isLastResort: newEntry?.isLastResort ?? false,
    };

    // Emit the event if notification is enabled
    if (this.notifyUser && this.config.emitEvent) {
      this.config.emitEvent(event);
    }

    log().info('Model fallback triggered', {
      from: currentModel,
      to: selection.selectedModel,
      reason: decision.reason,
      chainPosition,
    });

    return {
      success: true,
      newModel: selection.selectedModel,
      event,
    };
  }

  /**
   * Reset sticky retry states at turn boundary.
   */
  resetTurn(): void {
    if (this.config.fallbackConfig?.autoResetOnTurn !== false) {
      this.availabilityService.resetTurn();
    }
  }

  /**
   * Reset all fallback state.
   */
  reset(): void {
    this.availabilityService.reset();
  }

  /**
   * Get the full fallback chain.
   */
  getChain(): FallbackChainEntry[] {
    return [...this.chain];
  }

  /**
   * Check if fallback is enabled.
   */
  isEnabled(): boolean {
    return this.enabled;
  }
}

// ============================================================================
// Factory Function
// ============================================================================

/**
 * Create a fallback handler with default settings.
 */
export function createFallbackHandler(
  primaryModel: ModelId,
  fallbackConfig: FallbackConfig | undefined,
  availabilityService: ModelAvailabilityService,
  emitEvent?: (event: ModelFallbackEvent) => void,
): FallbackHandler {
  return new FallbackHandler({
    primaryModel,
    fallbackConfig,
    availabilityService,
    emitEvent,
  });
}
