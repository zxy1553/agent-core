export type SessionRunStatus = 'idle' | 'running' | 'completed' | 'failed' | 'interrupted';

export interface SessionRuntimeStateSnapshot {
  activeTurnId: string | null;
  activeTaskIds: string[];
  pendingApprovalIds: string[];
  lastRunStatus: SessionRunStatus;
  activeRequestId: string | null;
}

export class SessionRuntimeState {
  private activeTurnId: string | null = null;
  private activeTaskIds = new Set<string>();
  private pendingApprovalIds = new Set<string>();
  private lastRunStatus: SessionRunStatus = 'idle';
  private activeRequestId: string | null = null;
  private abortController: AbortController | null = null;

  snapshot(): SessionRuntimeStateSnapshot {
    return {
      activeTurnId: this.activeTurnId,
      activeTaskIds: [...this.activeTaskIds],
      pendingApprovalIds: [...this.pendingApprovalIds],
      lastRunStatus: this.lastRunStatus,
      activeRequestId: this.activeRequestId,
    };
  }

  reset(): void {
    this.activeTurnId = null;
    this.activeTaskIds.clear();
    this.pendingApprovalIds.clear();
    this.lastRunStatus = 'idle';
    this.activeRequestId = null;
    this.abortController = null;
  }

  beginRun(requestId: string, abortController: AbortController | null): void {
    this.activeTurnId = requestId;
    this.activeRequestId = requestId;
    this.abortController = abortController;
    this.lastRunStatus = 'running';
  }

  finishRun(status: Exclude<SessionRunStatus, 'running'>): void {
    this.lastRunStatus = status;
    this.activeTurnId = null;
    this.activeRequestId = null;
    this.abortController = null;
  }

  setAbortController(abortController: AbortController | null): void {
    this.abortController = abortController;
  }

  getAbortController(): AbortController | null {
    return this.abortController;
  }

  addActiveTask(taskId: string): void {
    this.activeTaskIds.add(taskId);
  }

  removeActiveTask(taskId: string): void {
    this.activeTaskIds.delete(taskId);
  }

  clearActiveTasks(): void {
    this.activeTaskIds.clear();
  }

  addPendingApproval(requestId: string): void {
    this.pendingApprovalIds.add(requestId);
  }

  removePendingApproval(requestId: string): void {
    this.pendingApprovalIds.delete(requestId);
  }

  clearPendingApprovals(): void {
    this.pendingApprovalIds.clear();
  }
}
