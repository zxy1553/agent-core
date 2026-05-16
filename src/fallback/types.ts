/**
 * Model Fallback Types -- Feature 50
 *
 * Core types for the model fallback system. When the primary LLM model
 * encounters rate limits (429), capacity errors, or becomes temporarily
 * unavailable, the fallback system automatically switches to an alternative
 * model while tracking health state.
 *
 * Design references:
 * - Gemini CLI: ModelAvailabilityService, ModelPolicy, FallbackStrategy
 * - OpenCode: Provider selection with weights and fallback
 * - Codex: Rate limit detection with model switching
 */

// ============================================================================
// Model Identification
// ============================================================================

/** Model identifier (e.g., "claude-3-5-sonnet", "gpt-4o") */
export type ModelId = string;

// ============================================================================
// Health State Types
// ============================================================================

/** Reasons for terminal (permanent) unavailability */
export type TerminalUnavailabilityReason = 'quota' | 'capacity';

/** Reasons for transient (per-turn) unavailability */
export type TurnUnavailabilityReason = 'retry_once_per_turn';

/** Union of all unavailability reasons */
export type UnavailabilityReason =
  | TerminalUnavailabilityReason
  | TurnUnavailabilityReason
  | 'unknown';

/** Health status of a model */
export type ModelHealthStatus = 'terminal' | 'sticky_retry' | 'healthy';

/**
 * Internal health state representation.
 * - terminal: Permanent failure (quota exhausted) -- no retry until reset
 * - sticky_retry: Transient failure -- one retry per turn allowed
 */
export type HealthState =
  | { status: 'terminal'; reason: TerminalUnavailabilityReason }
  | { status: 'sticky_retry'; reason: TurnUnavailabilityReason; consumed: boolean };

// ============================================================================
// Availability Snapshot & Selection
// ============================================================================

/**
 * Snapshot of a model's availability at a point in time.
 */
export interface ModelAvailabilitySnapshot {
  /** Whether the model is available for use */
  available: boolean;
  /** Reason for unavailability, if not available */
  reason?: UnavailabilityReason;
}

/**
 * Result of selecting a model from a fallback chain.
 */
export interface ModelSelectionResult {
  /** The selected model, or null if none available */
  selectedModel: ModelId | null;
  /** Number of attempts (for sticky_retry models) */
  attempts?: number;
  /** Models that were skipped and why */
  skipped: Array<{
    model: ModelId;
    reason: UnavailabilityReason;
  }>;
}

// ============================================================================
// Fallback Configuration
// ============================================================================

/**
 * Entry in the fallback chain.
 */
export interface FallbackChainEntry {
  /** Model identifier */
  model: ModelId;
  /** Whether this is a last-resort fallback (used even if marked terminal) */
  isLastResort?: boolean;
}

/**
 * Fallback configuration schema.
 */
export interface FallbackConfig {
  /** Enable/disable fallback system. Default: true */
  enabled?: boolean;
  /** Ordered list of fallback models. First is primary, rest are fallbacks. */
  chain?: FallbackChainEntry[];
  /** Emit model_fallback event to notify user. Default: true */
  notifyUser?: boolean;
  /** Auto-reset sticky_retry states on turn boundary. Default: true */
  autoResetOnTurn?: boolean;
}

// ============================================================================
// Fallback Event
// ============================================================================

/**
 * Reason for triggering fallback.
 */
export type FallbackTriggerReason = 'rate_limit' | 'capacity' | 'network' | 'unknown';

/**
 * Event emitted when a model fallback occurs.
 */
export interface ModelFallbackEvent {
  /** The model that failed */
  originalModel: ModelId;
  /** The model being switched to */
  fallbackModel: ModelId;
  /** Reason for the fallback */
  reason: FallbackTriggerReason;
  /** Error message from the original failure */
  errorMessage?: string;
  /** Position in the fallback chain (0 = primary, 1 = first fallback, etc.) */
  chainPosition: number;
  /** Whether this is a last-resort fallback */
  isLastResort: boolean;
}

// ============================================================================
// Fallback Intent (for user interaction, future use)
// ============================================================================

/**
 * User's intent after being prompted about fallback.
 * Reserved for future interactive fallback confirmation.
 */
export type FallbackIntent =
  | 'retry_always' // Switch to fallback model permanently for this session
  | 'retry_once' // Use fallback for this turn only
  | 'stop' // Stop execution, don't switch
  | 'retry_later'; // Wait and retry with original model later

/**
 * Action to take for a fallback policy.
 */
export type FallbackAction = 'silent' | 'prompt' | 'stop';
