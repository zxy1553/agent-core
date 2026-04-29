import type { LLMMessage, LLMToolCall } from './llm';
import type {
  RunHooks,
  ToolCallRecord,
  ToolResult,
  TurnContext,
  ToolDefinition,
} from './types';
import { ToolErrorType } from './types';
import type { CoreEventEmitter } from './events';
import type { ConversationSession } from './session';
import type { AgentCoreConfig } from './config';
import type { PermissionRule } from './permissions';
import type { TruncationOptions } from './tools/truncation';
import { getLogger } from './logger';
import { normalizeToolResult } from './tools/toolResult';
import { ToolExecutionError } from './errors';
import { evaluatePermission } from './permissions';
import { getModePermissionRules } from './modes';
import { truncateOutput } from './tools/truncation';
import { isFileFormattingTool, formatFile } from './formatter';
import { LintRunner, isFileEditingTool, formatLintErrors } from './lint';

function log() { return getLogger().child('ToolExecutionRuntime'); }

export interface ToolExecutionRuntimeState {
  effectiveTools: ToolDefinition[];
  llmTools: { current: unknown[] };
}

export interface ToolExecutionBatchResult {
  records: ToolCallRecord[];
  effectiveTools: ToolDefinition[];
  llmToolsMutated: boolean;
  changedFilesDetected: boolean;
}

export interface ToolExecutionRuntimeParams {
  calls: LLMToolCall[];
  hooks: RunHooks | undefined;
  turnCtx: TurnContext;
  truncation: TruncationOptions | undefined;
  modeId: string;
  appConfig?: AgentCoreConfig;
  assembledPermissionRules?: PermissionRule[];
  state: ToolExecutionRuntimeState;
  session: ConversationSession;
  stream: boolean;
  emitter: CoreEventEmitter;
  toolFailureTracker: {
    recordFailure(toolName: string): string | undefined;
    recordSuccess(toolName: string): void;
    getFailureCount(toolName: string): number;
  };
  workflowUpdate: (toolName: string) => void;
  snapshotBeforeCall?: (call: LLMToolCall) => Promise<void>;
  snapshotAfterCall?: (call: LLMToolCall) => Promise<void>;
  createCheckpoint?: (calls: LLMToolCall[]) => Promise<void>;
  hasChanges?: () => boolean;
  emitDiffEvent?: () => void;
}

function parseToolArgs(argsStr: string): Record<string, unknown> {
  try {
    return JSON.parse(argsStr);
  } catch {
    return {};
  }
}

function needsApprovalFallback(
  tool: ToolDefinition,
  toolsConfig?: { approval?: string },
): boolean {
  if (toolsConfig?.approval === 'always') return true;
  if (toolsConfig?.approval === 'never') return false;
  return tool.requiresApproval === 'always' || tool.requiresApproval === 'auto';
}

function getPermissionRules(
  modeId?: string,
  userRules?: PermissionRule[],
): PermissionRule[] | undefined {
  if (modeId) {
    return getModePermissionRules(modeId, userRules);
  }
  return userRules;
}

async function executeToolCall(
  tools: ToolDefinition[],
  call: LLMToolCall,
  hooks: RunHooks | undefined,
  turnCtx: TurnContext,
  truncationOptions?: TruncationOptions,
  modeId?: string,
  appConfig?: AgentCoreConfig,
  assembledPermissionRules?: PermissionRule[],
): Promise<ToolCallRecord> {
  const tool = tools.find((t) => t.name === call.function.name);
  const timestamp = Date.now();

  if (!tool) {
    return {
      toolName: call.function.name,
      args: {},
      result: `Error: Unknown tool "${call.function.name}"`,
      timestamp,
      approvalStatus: 'not_required',
    };
  }

  const args = parseToolArgs(call.function.arguments);
  const rules = assembledPermissionRules
    ? (modeId ? getModePermissionRules(modeId, assembledPermissionRules) : assembledPermissionRules)
    : getPermissionRules(modeId, appConfig?.tools?.rules);
  const permissionDecision = evaluatePermission(tool.name, args, rules);

  if (permissionDecision === 'deny') {
    log().info(`Tool call denied by policy: ${tool.name}`);
    return {
      toolName: tool.name,
      args,
      result: `Tool call denied by policy: ${tool.name}`,
      timestamp,
      approvalStatus: 'denied',
    };
  }

  if (permissionDecision !== 'allow' && (permissionDecision === 'ask' || needsApprovalFallback(tool, appConfig?.tools))) {
    if (hooks?.onToolApproval) {
      const decision = await hooks.onToolApproval({
        toolName: tool.name,
        args,
        rawArgs: call.function.arguments,
        tool,
      });
      if (!decision.approved) {
        return {
          toolName: tool.name,
          args,
          result: `Tool execution denied: ${decision.reason || 'User denied execution'}`,
          timestamp,
          approvalStatus: 'denied',
        };
      }
    }
  }

  if (hooks?.onBeforeToolExec) {
    const shouldProceed = await hooks.onBeforeToolExec(tool.name, args, turnCtx);
    if (shouldProceed === false) {
      return {
        toolName: tool.name,
        args,
        result: 'Tool execution skipped by hook',
        timestamp,
        approvalStatus: 'not_required',
      };
    }
  }

  let structured: ToolResult;
  try {
    const rawResult = await tool.execute(args);
    structured = normalizeToolResult(rawResult);
  } catch (err) {
    const execError = new ToolExecutionError(tool.name, err, { toolArgs: args });
    structured = {
      llmContent: execError.message,
      error: { message: execError.message, type: ToolErrorType.EXECUTION_FAILED },
    };
  }

  if (hooks?.onAfterToolExec) {
    const transformed = await hooks.onAfterToolExec(tool.name, args, structured.llmContent, turnCtx);
    if (typeof transformed === 'string') {
      structured = { ...structured, llmContent: transformed };
    }
  }

  let result = structured.llmContent;

  if (isFileFormattingTool(tool.name) && !structured.error) {
    try {
      const formatterEnabled = appConfig?.formatter?.enabled !== false;
      const filePath = args.path || args.filePath || args.file;
      if (formatterEnabled && typeof filePath === 'string') {
        const formatResult = await formatFile(filePath);
        if (!formatResult.success && formatResult.formatterName !== 'none') {
          log().warn('Formatter failed (non-blocking)', {
            tool: tool.name,
            formatter: formatResult.formatterName,
            exitCode: formatResult.exitCode,
          });
        }
      }
    } catch {
      log().debug('Formatter skipped (config not available)');
    }
  }

  if (isFileEditingTool(tool.name) && !structured.error) {
    try {
      const lintConfig = appConfig?.lint;
      if (lintConfig?.enabled) {
        const lintRunner = new LintRunner();
        const lintResult = await lintRunner.run(lintConfig);
        if (!lintResult.success && lintResult.output) {
          result += formatLintErrors(lintResult.output);
        }
      }
    } catch {
      log().debug('Lint-after-edit skipped (config not available)');
    }
  }

  const truncated = truncateOutput(result, truncationOptions);
  if (truncated.truncated) {
    result = truncated.content;
    structured = { ...structured, llmContent: result };
  }

  const wasApprovalRequired = permissionDecision === 'ask' ||
    (permissionDecision === null && needsApprovalFallback(tool, appConfig?.tools));

  return {
    toolName: tool.name,
    args,
    result,
    timestamp,
    approvalStatus: wasApprovalRequired ? 'approved' : 'not_required',
    structuredResult: structured,
  };
}

function deduplicateToolCalls(
  calls: LLMToolCall[],
  session: ConversationSession,
): LLMToolCall[] {
  if (calls.length <= 1) return calls;

  const seen = new Set<string>();
  const deduped: LLMToolCall[] = [];
  for (const call of calls) {
    const key = `${call.function.name}::${call.function.arguments}`;
    if (seen.has(key)) {
      log().warn('Duplicate tool call removed (same name + arguments)', {
        toolName: call.function.name,
        droppedId: call.id,
      });
      session.addMessage({
        role: 'tool',
        content: '[Duplicate call — merged with identical request]',
        toolCallId: call.id,
      });
      continue;
    }
    seen.add(key);
    deduped.push(call);
  }

  if (deduped.length < calls.length) {
    log().info(`Deduplicated tool calls: ${calls.length} → ${deduped.length}`);
  }

  return deduped;
}

function allSupportParallel(calls: LLMToolCall[], tools: ToolDefinition[]): boolean {
  return calls.length > 1 && calls.every((call) => {
    const tool = tools.find((t) => t.name === call.function.name);
    return tool ? tool.supportsParallel !== false : true;
  });
}

async function applyRecordToSession(
  record: ToolCallRecord,
  call: LLMToolCall,
  params: ToolExecutionRuntimeParams,
): Promise<void> {
  params.workflowUpdate(record.toolName);

  let toolContent = record.result;
  const isToolError = !!record.structuredResult?.error ||
    (record.result.startsWith('Tool "') && record.result.includes('failed:'));
  if (isToolError) {
    const deadLetterWarning = params.toolFailureTracker.recordFailure(record.toolName);
    if (deadLetterWarning) {
      toolContent = `${record.result}\n\n${deadLetterWarning}`;
    }
  } else {
    params.toolFailureTracker.recordSuccess(record.toolName);
  }

  if (record.structuredResult?.metadata?.imageMessage) {
    const imageMsg = record.structuredResult.metadata.imageMessage as LLMMessage;
    params.session.addMessage(imageMsg);
  }

  params.session.addMessage({
    role: 'tool',
    content: toolContent,
    toolCallId: call.id,
  });

  if (params.stream) {
    params.emitter.emit({
      type: 'tool_call_done',
      toolName: record.toolName,
      callId: call.id,
      result: record.result,
      displayContent: record.structuredResult?.displayContent,
      errorType: record.structuredResult?.error?.type,
      duration: 0,
    });
  }
}

export async function executeToolBatch(
  params: ToolExecutionRuntimeParams,
): Promise<ToolExecutionBatchResult> {
  const dedupedCalls = deduplicateToolCalls(params.calls, params.session);
  const appliedCallIds = new Set<string>();

  try {
    for (const call of dedupedCalls) {
      await params.snapshotBeforeCall?.(call);
    }

    await params.createCheckpoint?.(dedupedCalls);

    const runParallel = allSupportParallel(dedupedCalls, params.state.effectiveTools);
    const records: ToolCallRecord[] = [];

    if (runParallel) {
      const executed = await Promise.all(
        dedupedCalls.map((call) => executeToolCall(
          params.state.effectiveTools,
          call,
          params.hooks,
          params.turnCtx,
          params.truncation,
          params.modeId,
          params.appConfig,
          params.assembledPermissionRules,
        )),
      );

      for (let index = 0; index < executed.length; index += 1) {
        const record = executed[index];
        records.push(record);
        await applyRecordToSession(record, dedupedCalls[index], params);
        appliedCallIds.add(dedupedCalls[index].id);
      }
    } else {
      for (const call of dedupedCalls) {
        const record = await executeToolCall(
          params.state.effectiveTools,
          call,
          params.hooks,
          params.turnCtx,
          params.truncation,
          params.modeId,
          params.appConfig,
          params.assembledPermissionRules,
        );
        records.push(record);
        await applyRecordToSession(record, call, params);
        appliedCallIds.add(call.id);
      }
    }

    for (const call of dedupedCalls) {
      await params.snapshotAfterCall?.(call);
    }

    const changedFilesDetected = params.hasChanges?.() ?? false;
    if (changedFilesDetected) {
      params.emitDiffEvent?.();
    }

    return {
      records,
      effectiveTools: params.state.effectiveTools,
      llmToolsMutated: false,
      changedFilesDetected,
    };
  } catch (err) {
    const errorMessage = err instanceof Error ? err.message : String(err);
    const pendingCalls = dedupedCalls.filter((call) => !appliedCallIds.has(call.id));

    if (pendingCalls.length > 0) {
      log().warn('Tool batch aborted before all results were recorded', {
        error: errorMessage,
        pendingCallIds: pendingCalls.map((call) => call.id),
      });

      for (const call of pendingCalls) {
        params.session.addMessage({
          role: 'tool',
          content: `Tool execution interrupted before result was recorded: ${errorMessage}`,
          toolCallId: call.id,
        });
      }
    }

    throw err;
  }
}
