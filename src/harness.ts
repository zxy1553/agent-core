/**
 * Agent Harness helpers.
 *
 * This module owns the common run boundary used by entry points that call
 * runAgent(): session, emitter, lifecycle hooks, approval policy, and runtime
 * options composition.
 */

import {
  createEventBridge,
  type CoreEventEmitter,
  type CreateEventBridgeOptions,
} from './events';
import type { ConversationSession } from './session';
import type {
  RunHooks,
  RunOptions,
  ToolApprovalRequest,
  ToolApprovalResult,
} from './types';
import type { ContextRuntime } from './contextRuntime';

export type HarnessApprovalHandler = (
  request: ToolApprovalRequest,
) => ToolApprovalResult | Promise<ToolApprovalResult>;

export interface CreateHarnessRunOptionsInput {
  session: ConversationSession;
  emitter: CoreEventEmitter;
  stream: boolean;
  maxTurns?: number;
  model?: string;
  signal?: AbortSignal;
  contextRuntime?: ContextRuntime;
  runOptions?: Partial<RunOptions>;
  defaultToolApproval?: HarnessApprovalHandler;
  approvalRequestIdFactory?: CreateEventBridgeOptions['approvalRequestIdFactory'];
  onToolApprovalRequested?: CreateEventBridgeOptions['onToolApprovalRequested'];
}

function composeHarnessHooks(
  callerHooks: RunHooks | undefined,
  defaultToolApproval: HarnessApprovalHandler | undefined,
): RunHooks | undefined {
  if (!defaultToolApproval) {
    return callerHooks;
  }

  return {
    ...callerHooks,
    onToolApproval: async (request) => {
      const callerDecision = await callerHooks?.onToolApproval?.(request);
      if (callerDecision) {
        return callerDecision;
      }
      return defaultToolApproval(request);
    },
  };
}

/**
 * Build RunOptions for a harness-owned run boundary.
 *
 * Entry points may pass extra run options, but harness-owned fields
 * (session/emitter/signal/hooks/stream/contextRuntime) stay consistent.
 */
export function createHarnessRunOptions(
  input: CreateHarnessRunOptionsInput,
): RunOptions {
  const {
    session,
    emitter,
    stream,
    maxTurns,
    model,
    signal,
    contextRuntime,
    runOptions,
    defaultToolApproval,
    approvalRequestIdFactory,
    onToolApprovalRequested,
  } = input;

  const {
    hooks: callerHooks,
    session: _ignoredSession,
    emitter: _ignoredEmitter,
    signal: _ignoredSignal,
    stream: _ignoredStream,
    contextRuntime: _ignoredContextRuntime,
    maxTurns: overrideMaxTurns,
    model: overrideModel,
    ...extraRunOptions
  } = runOptions ?? {};

  const bridge = createEventBridge(emitter, {
    existingHooks: composeHarnessHooks(callerHooks, defaultToolApproval),
    approvalRequestIdFactory,
    onToolApprovalRequested,
  });

  return {
    ...extraRunOptions,
    maxTurns: overrideMaxTurns ?? maxTurns,
    model: overrideModel ?? model,
    stream,
    session,
    hooks: bridge.hooks,
    emitter,
    signal,
    contextRuntime,
  };
}
