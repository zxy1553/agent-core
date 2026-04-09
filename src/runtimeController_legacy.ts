import type { Agent } from './agent';
import {
  CoreEventEmitter,
  createEventBridge,
  type CoreEventEnvelope,
  type CoreSubmission,
} from './events';
import { ConversationSession } from './session';
import { getLogger } from './logger';
import { TaskManager, TaskKind } from './task';
import type { SessionTask, TaskContext, TaskResult } from './task';
import type {
  AgentRunResult,
  RunOptions,
  ToolApprovalRequest,
  ToolApprovalResult,
} from './types';
import type { LLMContentPart, LLMMessage } from './llm';

const DEFAULT_EVENT_BUFFER_SIZE = 256;
const DEFAULT_APPROVAL_TIMEOUT_MS = 60_000;
const DEFAULT_MAX_TURNS = 15;

function log() {
  return getLogger().child('SharedRuntimeController');
}

function createDefaultRequestId(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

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

export interface SharedRuntimeControllerOptions {
  agent: Agent;
  session?: ConversationSession;
  maxTurns?: number;
  eventBufferSize?: number;
  approvalTimeoutMs?: number;
  runAgent: (
    input: string | LLMContentPart[],
    options?: Partial<RunOptions>,
  ) => Promise<AgentRunResult>;
  requestIdFactory?: () => string;
  approvalIdFactory?: (request: ToolApprovalRequest) => string;
  approvalResponseDriver?: (
    requestId: string,
    request: ToolApprovalRequest,
  ) => void;
}

export class SharedRuntimeController {
  readonly agent: Agent;
  readonly session: ConversationSession;
  readonly emitter: CoreEventEmitter;
  readonly taskManager: TaskManager;

  private readonly eventBufferSize: number;
  private readonly approvalTimeoutMs: number;
  private readonly defaultMaxTurns: number;
  private readonly runAgent: SharedRuntimeControllerOptions['runAgent'];
  private readonly requestIdFactory: () => string;
  private readonly approvalIdFactory: (request: ToolApprovalRequest) => string;
  private readonly approvalResponseDriver?: SharedRuntimeControllerOptions['approvalResponseDriver'];

  private readonly eventBuffer: CoreEventEnvelope[] = [];
  private readonly pendingApprovals = new Map<
    string,
    {
      resolve: (result: ToolApprovalResult) => void;
      timer: ReturnType<typeof setTimeout>;
      request: ToolApprovalRequest;
    }
  >();

  private activeRunDone: Promise<void> | null = null;
  private disposed = false;
  private readonly unsubscribeBuffering: () => void;

  constructor(options: SharedRuntimeControllerOptions) {
    this.agent = options.agent;
    this.session = options.session ?? new ConversationSession({ model: options.agent.model });
    this.emitter = new CoreEventEmitter();
    this.taskManager = new TaskManager();
    this.eventBufferSize = options.eventBufferSize ?? DEFAULT_EVENT_BUFFER_SIZE;
    this.approvalTimeoutMs = options.approvalTimeoutMs ?? DEFAULT_APPROVAL_TIMEOUT_MS;
    this.defaultMaxTurns = options.maxTurns ?? DEFAULT_MAX_TURNS;
    this.runAgent = options.runAgent;
    this.requestIdFactory = options.requestIdFactory ?? (() => createDefaultRequestId('req'));
    this.approvalIdFactory = options.approvalIdFactory
      ?? ((request) => createDefaultRequestId(`approval_${request.toolName}`));
    this.approvalResponseDriver = options.approvalResponseDriver;

    this.unsubscribeBuffering = this.emitter.on((envelope) => {
      this.eventBuffer.push(envelope);
      while (this.eventBuffer.length > this.eventBufferSize) {
        this.eventBuffer.shift();
      }
    });

    this.taskManager.on((event) => {
      if (event.type === 'task_spawned' || event.type === 'task_running') {
        this.session.markTaskActive(event.taskId);
        return;
      }

      if (
        event.type === 'task_completed'
        || event.type === 'task_failed'
        || event.type === 'task_aborted'
      ) {
        this.session.markTaskInactive(event.taskId);
      }
    });
  }

  subscribe(handler: (event: CoreEventEnvelope) => void): () => void {
    return this.emitter.on(handler);
  }

  getBufferedEvents(afterSeq?: number): CoreEventEnvelope[] {
    if (afterSeq === undefined) {
      return [...this.eventBuffer];
    }
    return this.eventBuffer.filter((event) => event.seq > afterSeq);
  }

  getSessionInfo(): RuntimeControllerSessionInfo {
    const runtimeState = this.session.runtimeState;
    return {
      sessionId: this.session.id,
      model: this.session.config.model,
      messageCount: this.session.messageCount,
      turnCount: this.session.turnCount,
      isRunning: runtimeState.lastRunStatus === 'running' || runtimeState.activeTaskIds.length > 0,
      pendingApprovalCount: runtimeState.pendingApprovalIds.length,
      eventBufferSize: this.eventBuffer.length,
      activeRequestId: runtimeState.activeRequestId ?? undefined,
    };
  }

  getMessageHistory(): readonly LLMMessage[] {
    return this.session.getHistory().map((message) => ({ ...message }));
  }

  async submit(input: CoreSubmission): Promise<RuntimeControllerSubmissionResult> {
    switch (input.type) {
      case 'user_message':
        return this.submitUserMessage(input.content, input.options);
      case 'approval_response': {
        const accepted = this.respondToApproval(input.requestId, {
          approved: input.approved,
          reason: input.reason,
        });
        return {
          accepted,
          sessionId: this.session.id,
          requestId: input.requestId,
          note: accepted ? undefined : 'No pending approval found',
        };
      }
      case 'interrupt': {
        const interrupted = await this.interrupt();
        return {
          accepted: interrupted,
          sessionId: this.session.id,
          note: interrupted ? undefined : 'No active run',
        };
      }
      case 'session_configure':
        return {
          accepted: false,
          sessionId: this.session.id,
          note: 'Session reconfiguration is not implemented yet',
        };
      default:
        return {
          accepted: false,
          sessionId: this.session.id,
          note: 'Unsupported submission',
        };
    }
  }

  async interrupt(): Promise<boolean> {
    const active = this.taskManager.getActive();
    const hadActiveRun = active !== undefined || this.session.getRunAbortController() !== null;

    if (!hadActiveRun) {
      return false;
    }

    this.session.finishActiveRun('interrupted');
    this.resolveAllPendingApprovals({
      approved: false,
      reason: 'Run interrupted by user',
    });

    await this.taskManager.abortAll('user-interrupt');
    this.session.getRunAbortController()?.abort();
    this.emitter.emit({ type: 'status', message: 'Run interrupted by user' });
    return true;
  }

  async awaitIdle(): Promise<void> {
    await this.activeRunDone;
  }

  async destroy(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;

    this.resolveAllPendingApprovals({
      approved: false,
      reason: 'Runtime controller destroyed',
    });

    await this.interrupt();
    this.unsubscribeBuffering();
    this.taskManager.removeAllListeners();
    this.emitter.removeAllListeners();
  }

  private async submitUserMessage(
    content: string | LLMContentPart[],
    options?: Partial<RunOptions>,
  ): Promise<RuntimeControllerSubmissionResult> {
    if (this.disposed) {
      return {
        accepted: false,
        sessionId: this.session.id,
        note: 'Runtime controller is destroyed',
      };
    }

    if (this.taskManager.getActive()) {
      this.resolveAllPendingApprovals({
        approved: false,
        reason: 'Run superseded by a new submission',
      });
    }

    const requestId = this.requestIdFactory();
    this.emitter.setCorrelationId(requestId);

    void this.startRun(content, requestId, options);

    return {
      accepted: true,
      sessionId: this.session.id,
      requestId,
    };
  }

  private async startRun(
    content: string | LLMContentPart[],
    requestId: string,
    options?: Partial<RunOptions>,
  ): Promise<void> {
    const abortController = new AbortController();
    let finalStatus: 'completed' | 'failed' | 'interrupted' = 'completed';

    this.session.beginActiveRun(requestId, abortController);
    this.emitter.emit({ type: 'run_start' });

    const bridge = createEventBridge(this.emitter, {
      approvalRequestIdFactory: (request) => this.approvalIdFactory(request),
      onToolApprovalRequested: async (request, approvalRequestId) => {
        return this.waitForApproval(approvalRequestId, request);
      },
    });

    const runOptions: RunOptions = {
      maxTurns: this.defaultMaxTurns,
      stream: true,
      session: this.session,
      hooks: bridge.hooks,
      onEvent: bridge.onEvent,
      signal: abortController.signal,
      ...options,
    };

    const regularTask: SessionTask = {
      kind: TaskKind.Regular,
      run: async (_ctx: TaskContext, signal: AbortSignal): Promise<TaskResult> => {
        const result = await this.runAgent(content, {
          ...runOptions,
          signal,
        });

        if (result.error) {
          finalStatus = signal.aborted ? 'interrupted' : 'failed';
          this.emitter.emit({
            type: 'run_error',
            error: result.error,
            partial: result.success,
          });
        } else {
          finalStatus = 'completed';
          this.emitter.emit({ type: 'run_complete', result });
        }

        return {
          success: result.success,
          output: result.output,
          error: result.error,
        };
      },
    };

    try {
      const running = await this.taskManager.spawn(regularTask, this.session, {
        emitEvent: bridge.onEvent,
      });

      this.activeRunDone = running.done.finally(() => {
        this.session.finishActiveRun(finalStatus);
        this.resolveAllPendingApprovals({
          approved: false,
          reason: 'Run ended before approval was provided',
        });
      });

      await this.activeRunDone;
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      log().error('Failed to start runtime-controlled run', {
        requestId,
        error: err.message,
      });
      this.emitter.emit({ type: 'run_error', error: err, partial: false });
      this.session.finishActiveRun('failed');
      this.resolveAllPendingApprovals({
        approved: false,
        reason: 'Run failed before approval was provided',
      });
      this.activeRunDone = null;
    }
  }

  private waitForApproval(
    requestId: string,
    request: ToolApprovalRequest,
  ): Promise<ToolApprovalResult> {
    return new Promise<ToolApprovalResult>((resolve) => {
      const timer = setTimeout(() => {
        if (!this.pendingApprovals.has(requestId)) {
          return;
        }
        this.pendingApprovals.delete(requestId);
        this.session.markApprovalResolved(requestId);
        resolve({ approved: false, reason: 'Approval timed out' });
      }, this.approvalTimeoutMs);

      this.pendingApprovals.set(requestId, {
        resolve,
        timer,
        request,
      });
      this.session.markApprovalPending(requestId);

      this.approvalResponseDriver?.(requestId, request);
    });
  }

  private respondToApproval(
    requestId: string,
    result: ToolApprovalResult,
  ): boolean {
    const pending = this.pendingApprovals.get(requestId);
    if (!pending) {
      return false;
    }

    clearTimeout(pending.timer);
    this.pendingApprovals.delete(requestId);
    this.session.markApprovalResolved(requestId);
    pending.resolve(result);
    return true;
  }

  private resolveAllPendingApprovals(result: ToolApprovalResult): void {
    for (const [requestId, pending] of this.pendingApprovals.entries()) {
      clearTimeout(pending.timer);
      this.pendingApprovals.delete(requestId);
      this.session.markApprovalResolved(requestId);
      pending.resolve(result);
    }
    this.session.clearPendingApprovals();
  }
}
