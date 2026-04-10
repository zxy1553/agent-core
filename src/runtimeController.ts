/**
 * RuntimeController -- composes ApprovalController and ContextRuntime into
 * a single orchestration layer that owns the SQ/EQ protocol, run lifecycle,
 * and event buffering.
 *
 * The legacy SharedRuntimeController is re-exported for backward compatibility
 * until adapters are migrated (Tasks 11-12).
 */

import type {
  CoreEventEmitter,
  CoreEventEnvelope,
  CoreSubmission,
} from './events';
import { createEventBridge } from './events';
import type { ConversationSession } from './session';
import type { ApprovalController } from './approvalController';
import type { ContextRuntime, ContextRuntimeState } from './contextRuntime';
import type {
  AgentRunResult,
  RunOptions,
} from './types';
import type { LLMContentPart } from './llm';
import { getLogger } from './logger';

// Re-export legacy controller for backward compat (Tasks 11-12 will remove)
export { SharedRuntimeController } from './runtimeController_legacy';
export type {
  SharedRuntimeControllerOptions,
} from './runtimeController_legacy';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const DEFAULT_EVENT_BUFFER_SIZE = 256;
const DEFAULT_MAX_TURNS = 15;

function log() {
  return getLogger().child('RuntimeController');
}

function createDefaultRequestId(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface RuntimeControllerSessionInfo {
  sessionId: string;
  model?: string;
  messageCount: number;
  turnCount: number;
  isRunning: boolean;
  pendingApprovalCount: number;
  eventBufferSize: number;
  activeRequestId?: string;
}

export interface RuntimeControllerSubmissionResult {
  accepted: boolean;
  sessionId: string;
  requestId?: string;
  note?: string;
}

export interface RuntimeControllerOptions {
  session: ConversationSession;
  emitter: CoreEventEmitter;
  contextRuntime: ContextRuntime;
  approvalController: ApprovalController;
  runAgent: (
    input: string | LLMContentPart[],
    options?: Partial<RunOptions>,
  ) => Promise<AgentRunResult>;
  eventBufferSize?: number;
  maxTurns?: number;
  requestIdFactory?: () => string;
}

// ---------------------------------------------------------------------------
// RuntimeController
// ---------------------------------------------------------------------------

export class RuntimeController {
  private readonly _approvalController: ApprovalController;
  private readonly _contextRuntime: ContextRuntime;
  private readonly _emitter: CoreEventEmitter;
  private readonly _session: ConversationSession;
  private readonly _runAgent: RuntimeControllerOptions['runAgent'];
  private readonly _maxTurns: number;
  private readonly _requestIdFactory: () => string;

  // Run state
  private _activeRun: Promise<AgentRunResult> | null = null;
  private _abortController: AbortController | null = null;

  // Event buffer (circular)
  private readonly _eventBuffer: CoreEventEnvelope[] = [];
  private readonly _maxBufferSize: number;

  private _disposed = false;
  private readonly _unsubscribeBuffering: () => void;

  constructor(options: RuntimeControllerOptions) {
    this._session = options.session;
    this._emitter = options.emitter;
    this._contextRuntime = options.contextRuntime;
    this._approvalController = options.approvalController;
    this._runAgent = options.runAgent;
    this._maxTurns = options.maxTurns ?? DEFAULT_MAX_TURNS;
    this._maxBufferSize = options.eventBufferSize ?? DEFAULT_EVENT_BUFFER_SIZE;
    this._requestIdFactory = options.requestIdFactory
      ?? (() => createDefaultRequestId('req'));

    // Buffer all events in a circular buffer
    this._unsubscribeBuffering = this._emitter.on((envelope) => {
      this._eventBuffer.push(envelope);
      while (this._eventBuffer.length > this._maxBufferSize) {
        this._eventBuffer.shift();
      }
    });
  }

  // -----------------------------------------------------------------------
  // Accessors
  // -----------------------------------------------------------------------

  get session(): ConversationSession {
    return this._session;
  }

  get emitter(): CoreEventEmitter {
    return this._emitter;
  }

  get approvalController(): ApprovalController {
    return this._approvalController;
  }

  get contextRuntime(): ContextRuntime {
    return this._contextRuntime;
  }

  // -----------------------------------------------------------------------
  // SQ: Submissions
  // -----------------------------------------------------------------------

  async submit(input: CoreSubmission): Promise<RuntimeControllerSubmissionResult> {
    switch (input.type) {
      case 'user_message':
        return this._submitUserMessage(input.content, input.options);

      case 'approval_response': {
        const accepted = this._approvalController.resolveApproval(
          input.requestId,
          { approved: input.approved, reason: input.reason },
        );
        return {
          accepted,
          sessionId: this._session.id,
          requestId: input.requestId,
          note: accepted ? undefined : 'No pending approval found',
        };
      }

      case 'interrupt': {
        const interrupted = await this._interrupt();
        return {
          accepted: interrupted,
          sessionId: this._session.id,
          note: interrupted ? undefined : 'No active run',
        };
      }

      case 'session_configure':
        return {
          accepted: true,
          sessionId: this._session.id,
          note: 'Session configuration accepted (no-op)',
        };

      default:
        return {
          accepted: false,
          sessionId: this._session.id,
          note: 'Unsupported submission',
        };
    }
  }

  // -----------------------------------------------------------------------
  // EQ: Events
  // -----------------------------------------------------------------------

  subscribe(handler: (event: CoreEventEnvelope) => void): () => void {
    return this._emitter.on(handler);
  }

  getEventsSince(afterSeq: number): CoreEventEnvelope[] {
    return this._eventBuffer.filter((e) => e.seq > afterSeq);
  }

  // -----------------------------------------------------------------------
  // State queries
  // -----------------------------------------------------------------------

  isRunning(): boolean {
    return this._activeRun !== null;
  }

  /**
   * Wait until the current run (if any) completes.
   * Resolves immediately if no run is active.
   */
  async awaitIdle(): Promise<void> {
    if (this._activeRun) {
      try {
        await this._activeRun;
      } catch {
        // swallow -- errors already handled in _startRun
      }
    }
  }

  getContextState(): Readonly<ContextRuntimeState> {
    return this._contextRuntime.getState();
  }

  getSessionInfo(): RuntimeControllerSessionInfo {
    return {
      sessionId: this._session.id,
      model: this._session.config.model,
      messageCount: this._session.messageCount,
      turnCount: this._session.turnCount,
      isRunning: this.isRunning(),
      pendingApprovalCount: this._approvalController.getPendingApprovals().length,
      eventBufferSize: this._eventBuffer.length,
    };
  }

  // -----------------------------------------------------------------------
  // Cleanup
  // -----------------------------------------------------------------------

  async destroy(): Promise<void> {
    if (this._disposed) return;
    this._disposed = true;

    this._approvalController.destroy();
    await this._interrupt();
    this._unsubscribeBuffering();
    this._emitter.removeAllListeners();
  }

  // -----------------------------------------------------------------------
  // Internals
  // -----------------------------------------------------------------------

  private async _submitUserMessage(
    content: string | LLMContentPart[],
    options?: Partial<RunOptions>,
  ): Promise<RuntimeControllerSubmissionResult> {
    if (this._disposed) {
      return {
        accepted: false,
        sessionId: this._session.id,
        note: 'Runtime controller is destroyed',
      };
    }

    if (this.isRunning()) {
      return {
        accepted: false,
        sessionId: this._session.id,
        note: 'A run is already active',
      };
    }

    const requestId = this._requestIdFactory();
    this._emitter.setCorrelationId(requestId);

    void this._startRun(content, requestId, options);

    return {
      accepted: true,
      sessionId: this._session.id,
      requestId,
    };
  }

  private async _startRun(
    content: string | LLMContentPart[],
    requestId: string,
    options?: Partial<RunOptions>,
  ): Promise<void> {
    const abortController = new AbortController();
    this._abortController = abortController;

    this._emitter.emit({ type: 'run_start' });

    const bridge = createEventBridge(this._emitter, {
      approvalRequestIdFactory: (request) => this._approvalController.idFactory(request),
      onToolApprovalRequested: async (request, approvalRequestId) => {
        return this._approvalController.waitForApproval(approvalRequestId, request);
      },
    });

    const runOptions: RunOptions = {
      maxTurns: this._maxTurns,
      stream: true,
      session: this._session,
      hooks: bridge.hooks,
      onEvent: bridge.onEvent,
      signal: abortController.signal,
      emitter: this._emitter,
      ...options,
    };

    const runPromise = this._runAgent(content, runOptions)
      .then((result) => {
        if (result.error) {
          this._emitter.emit({
            type: 'run_error',
            error: result.error,
            partial: result.success,
            outcome: result.success ? 'partial' : 'failed',
          });
        } else {
          this._emitter.emit({
            type: 'run_complete',
            result,
            outcome: 'completed',
          });
        }
        return result;
      })
      .catch((err: unknown) => {
        const error = err instanceof Error ? err : new Error(String(err));
        log().error('Run failed', { requestId, error: error.message });
        this._emitter.emit({ type: 'run_error', error, partial: false, outcome: 'failed' });
        return {
          success: false,
          output: '',
          toolCalls: [],
          error,
        } as AgentRunResult;
      })
      .finally(() => {
        this._activeRun = null;
        this._abortController = null;
        this._approvalController.resolveAllPending({
          approved: false,
          reason: 'Run ended before approval was provided',
        });
      });

    this._activeRun = runPromise;
  }

  private async _interrupt(): Promise<boolean> {
    if (!this._activeRun) {
      return false;
    }

    this._approvalController.resolveAllPending({
      approved: false,
      reason: 'Run interrupted by user',
    });

    this._abortController?.abort();
    // Emit structured recovery event (Feature 76)
    this._emitter.emit({
      type: 'runtime_recovery',
      result: {
        disposition: 'abort_run',
        failureKind: 'interrupt_requested',
        severity: 'user_action',
        rollbackApplied: false,
        checkpointRestored: false,
        userVisibleMessage: 'Run interrupted by user.',
        warnings: [],
      },
      turnIndex: -1,
    } as import('./events').RuntimeRecoveryEvent);
    this._emitter.emit({
      type: 'run_interrupted',
      outcome: 'interrupted',
      reason: 'user_abort',
      turnIndex: -1,
    });
    this._emitter.emit({ type: 'status', message: 'Run interrupted by user' });

    try {
      await this._activeRun;
    } catch {
      // swallow -- already handled in _startRun
    }

    return true;
  }
}
