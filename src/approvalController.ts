/**
 * ApprovalController -- standalone approval/interrupt gating logic.
 *
 * Extracted from SharedRuntimeController (Feature #74) to separate the
 * narrow approval concern from the broader runtime orchestration.
 */

import type { ToolApprovalRequest, ToolApprovalResult } from './types';
import type { CoreEventEmitter } from './events';
import { getLogger } from './logger';

const DEFAULT_APPROVAL_TIMEOUT_MS = 60_000;

function log() {
  return getLogger().child('ApprovalController');
}

function createDefaultApprovalId(request?: ToolApprovalRequest): string {
  const prefix = request ? `approval_${request.toolName}` : 'approval';
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

export interface ApprovalControllerOptions {
  emitter: CoreEventEmitter;
  approvalTimeoutMs?: number;
  approvalIdFactory?: (request?: ToolApprovalRequest) => string;
  approvalResponseDriver?: (requestId: string, request: ToolApprovalRequest) => void;
}

interface PendingApproval {
  resolve: (result: ToolApprovalResult) => void;
  timer: ReturnType<typeof setTimeout>;
  request: ToolApprovalRequest;
}

export class ApprovalController {
  private readonly emitter: CoreEventEmitter;
  private readonly approvalTimeoutMs: number;
  private readonly _idFactory: (request?: ToolApprovalRequest) => string;
  private readonly approvalResponseDriver?: (requestId: string, request: ToolApprovalRequest) => void;
  private readonly pendingApprovals = new Map<string, PendingApproval>();
  private disposed = false;

  constructor(options: ApprovalControllerOptions) {
    this.emitter = options.emitter;
    this.approvalTimeoutMs = options.approvalTimeoutMs ?? DEFAULT_APPROVAL_TIMEOUT_MS;
    this._idFactory = options.approvalIdFactory ?? createDefaultApprovalId;
    this.approvalResponseDriver = options.approvalResponseDriver;
  }

  get idFactory(): (request?: ToolApprovalRequest) => string {
    return this._idFactory;
  }

  waitForApproval(
    requestId: string,
    request: ToolApprovalRequest,
  ): Promise<ToolApprovalResult> {
    return new Promise<ToolApprovalResult>((resolve) => {
      const timer = setTimeout(() => {
        if (!this.pendingApprovals.has(requestId)) {
          return;
        }
        this.pendingApprovals.delete(requestId);
        log().warn('Approval timed out', { requestId, toolName: request.toolName });
        resolve({ approved: false, reason: 'Approval timed out' });
      }, this.approvalTimeoutMs);

      this.pendingApprovals.set(requestId, { resolve, timer, request });

      this.approvalResponseDriver?.(requestId, request);
    });
  }

  resolveApproval(requestId: string, result: ToolApprovalResult): boolean {
    const pending = this.pendingApprovals.get(requestId);
    if (!pending) {
      return false;
    }

    clearTimeout(pending.timer);
    this.pendingApprovals.delete(requestId);
    pending.resolve(result);
    return true;
  }

  resolveAllPending(result: ToolApprovalResult): void {
    for (const [requestId, pending] of this.pendingApprovals.entries()) {
      clearTimeout(pending.timer);
      this.pendingApprovals.delete(requestId);
      pending.resolve(result);
    }
  }

  hasPendingApprovals(): boolean {
    return this.pendingApprovals.size > 0;
  }

  getPendingApprovals(): Array<{ requestId: string; request: ToolApprovalRequest }> {
    const result: Array<{ requestId: string; request: ToolApprovalRequest }> = [];
    for (const [requestId, pending] of this.pendingApprovals.entries()) {
      result.push({ requestId, request: pending.request });
    }
    return result;
  }

  destroy(): void {
    if (this.disposed) return;
    this.disposed = true;

    this.resolveAllPending({
      approved: false,
      reason: 'ApprovalController destroyed',
    });
  }
}
