/**
 * Model Availability Service -- Feature 50
 *
 * Tracks health state per model and provides availability snapshots.
 * Supports terminal failures (quota exhausted) and transient failures
 * (sticky_retry -- one retry per turn).
 *
 * Design references:
 * - Gemini CLI: ModelAvailabilityService in packages/core/src/availability/
 */

import type {
  ModelId,
  HealthState,
  ModelAvailabilitySnapshot,
  ModelSelectionResult,
  TerminalUnavailabilityReason,
} from './types';
import { getLogger } from '../logger';

function log() {
  return getLogger().child('ModelAvailability');
}

// ============================================================================
// ModelAvailabilityService
// ============================================================================

/**
 * Service that tracks model health states and provides availability snapshots.
 *
 * Health states:
 * - terminal: Permanent failure (quota exhausted) -- no retry until reset
 * - sticky_retry: Transient failure -- one retry per turn allowed
 *
 * The service is designed to be used within a session and reset on turn
 * boundaries for sticky_retry states.
 */
export class ModelAvailabilityService {
  private readonly health = new Map<ModelId, HealthState>();

  // -----------------------------------------------------------------------
  // State mutations
  // -----------------------------------------------------------------------

  /**
   * Mark a model as terminally unavailable (e.g., quota exhausted).
   * Terminal failures persist until explicitly cleared.
   */
  markTerminal(model: ModelId, reason: TerminalUnavailabilityReason): void {
    this.setState(model, {
      status: 'terminal',
      reason,
    });
    log().info('Model marked terminal', { model, reason });
  }

  /**
   * Mark a model as healthy (clear all failure states).
   */
  markHealthy(model: ModelId): void {
    this.clearState(model);
    log().debug('Model marked healthy', { model });
  }

  /**
   * Mark a model for sticky retry (transient failure).
   * Allows one retry per turn. Does not override terminal failures.
   */
  markRetryOncePerTurn(model: ModelId): void {
    const currentState = this.health.get(model);

    // Do not override a terminal failure with a transient one
    if (currentState?.status === 'terminal') {
      log().debug('Not overriding terminal with sticky_retry', { model });
      return;
    }

    // Only reset consumption if we are not already in sticky_retry state
    // This prevents infinite loops if the model fails repeatedly in the same turn
    let consumed = false;
    if (currentState?.status === 'sticky_retry') {
      consumed = currentState.consumed;
    }

    this.setState(model, {
      status: 'sticky_retry',
      reason: 'retry_once_per_turn',
      consumed,
    });
    log().info('Model marked for sticky retry', { model, consumed });
  }

  /**
   * Consume a sticky retry attempt.
   * After consumption, the model is unavailable for the rest of the turn.
   */
  consumeStickyAttempt(model: ModelId): void {
    const state = this.health.get(model);
    if (state?.status === 'sticky_retry') {
      this.setState(model, { ...state, consumed: true });
      log().debug('Sticky attempt consumed', { model });
    }
  }

  // -----------------------------------------------------------------------
  // Queries
  // -----------------------------------------------------------------------

  /**
   * Get a snapshot of a model's availability.
   */
  snapshot(model: ModelId): ModelAvailabilitySnapshot {
    const state = this.health.get(model);

    if (!state) {
      return { available: true };
    }

    if (state.status === 'terminal') {
      return { available: false, reason: state.reason };
    }

    if (state.status === 'sticky_retry' && state.consumed) {
      return { available: false, reason: state.reason };
    }

    return { available: true };
  }

  /**
   * Select the first available model from a list.
   * Returns the selection result with skipped models.
   */
  selectFirstAvailable(models: ModelId[]): ModelSelectionResult {
    const skipped: ModelSelectionResult['skipped'] = [];

    for (const model of models) {
      const snapshot = this.snapshot(model);
      if (snapshot.available) {
        const state = this.health.get(model);
        // A sticky model is being attempted, so note that
        const attempts = state?.status === 'sticky_retry' ? 1 : undefined;
        log().info('Selected available model', { model, attempts, skippedCount: skipped.length });
        return { selectedModel: model, skipped, attempts };
      } else {
        skipped.push({ model, reason: snapshot.reason ?? 'unknown' });
      }
    }

    log().warn('No available models in chain', { skippedCount: skipped.length });
    return { selectedModel: null, skipped };
  }

  /**
   * Check if a specific model is available.
   */
  isAvailable(model: ModelId): boolean {
    return this.snapshot(model).available;
  }

  /**
   * Get the current health status of a model.
   */
  getHealthStatus(model: ModelId): 'healthy' | 'terminal' | 'sticky_retry' {
    const state = this.health.get(model);
    if (!state) return 'healthy';
    return state.status;
  }

  /**
   * Get all models currently tracked with their health states.
   */
  getAllTracked(): Array<{ model: ModelId; state: HealthState }> {
    const result: Array<{ model: ModelId; state: HealthState }> = [];
    for (const [model, state] of this.health.entries()) {
      result.push({ model, state });
    }
    return result;
  }

  // -----------------------------------------------------------------------
  // Reset operations
  // -----------------------------------------------------------------------

  /**
   * Reset sticky_retry states at turn boundary.
   * Terminal failures persist across turns.
   */
  resetTurn(): void {
    let resetCount = 0;
    for (const [model, state] of this.health.entries()) {
      if (state.status === 'sticky_retry') {
        this.setState(model, { ...state, consumed: false });
        resetCount++;
      }
    }
    if (resetCount > 0) {
      log().debug('Reset sticky retry states for new turn', { resetCount });
    }
  }

  /**
   * Reset all state (clear all tracked models).
   */
  reset(): void {
    this.health.clear();
    log().info('All model availability state cleared');
  }

  // -----------------------------------------------------------------------
  // Private helpers
  // -----------------------------------------------------------------------

  private setState(model: ModelId, nextState: HealthState): void {
    this.health.set(model, nextState);
  }

  private clearState(model: ModelId): void {
    this.health.delete(model);
  }
}

// ============================================================================
// Singleton for session-scoped usage
// ============================================================================

let _instance: ModelAvailabilityService | null = null;

/**
 * Get the global ModelAvailabilityService instance.
 * Creates one if it doesn't exist.
 */
export function getModelAvailabilityService(): ModelAvailabilityService {
  if (!_instance) {
    _instance = new ModelAvailabilityService();
  }
  return _instance;
}

/**
 * Reset the global instance (for testing or session reset).
 */
export function resetModelAvailabilityService(): void {
  _instance = null;
}
