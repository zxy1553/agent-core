import { ApprovalController, type ApprovalControllerOptions } from '../approvalController';
import { CoreEventEmitter } from '../events';
import type { ToolApprovalRequest, ToolApprovalResult } from '../types';

function makeRequest(toolName = 'shell'): ToolApprovalRequest {
  return { toolName, args: { cmd: 'ls' }, rawArgs: '{"cmd":"ls"}' };
}

function createController(overrides?: Partial<ApprovalControllerOptions>): ApprovalController {
  const emitter = new CoreEventEmitter();
  return new ApprovalController({
    emitter,
    ...overrides,
  });
}

describe('ApprovalController', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('should resolve approval with approved=true when responded', async () => {
    const ctrl = createController();
    const request = makeRequest();
    const requestId = 'req-1';

    const promise = ctrl.waitForApproval(requestId, request);
    const resolved = ctrl.resolveApproval(requestId, { approved: true });

    expect(resolved).toBe(true);
    const result = await promise;
    expect(result.approved).toBe(true);

    ctrl.destroy();
  });

  it('should resolve all pending approvals on resolveAllPending', async () => {
    const ctrl = createController();
    const p1 = ctrl.waitForApproval('req-1', makeRequest('tool-a'));
    const p2 = ctrl.waitForApproval('req-2', makeRequest('tool-b'));

    ctrl.resolveAllPending({ approved: false, reason: 'interrupted' });

    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.approved).toBe(false);
    expect(r1.reason).toBe('interrupted');
    expect(r2.approved).toBe(false);
    expect(r2.reason).toBe('interrupted');

    expect(ctrl.hasPendingApprovals()).toBe(false);
    ctrl.destroy();
  });

  it('should timeout after configured ms', async () => {
    jest.useFakeTimers();
    const ctrl = createController({ approvalTimeoutMs: 100 });
    const request = makeRequest();

    const promise = ctrl.waitForApproval('req-timeout', request);

    jest.advanceTimersByTime(101);

    const result = await promise;
    expect(result.approved).toBe(false);
    expect(result.reason).toContain('timed out');

    ctrl.destroy();
  });

  it('should return false from resolveApproval for unknown ID', () => {
    const ctrl = createController();

    const result = ctrl.resolveApproval('nonexistent', { approved: true });
    expect(result).toBe(false);

    ctrl.destroy();
  });

  it('should call approvalResponseDriver when provided', async () => {
    const driver = jest.fn();
    const ctrl = createController({ approvalResponseDriver: driver });
    const request = makeRequest();

    const promise = ctrl.waitForApproval('req-driver', request);
    expect(driver).toHaveBeenCalledWith('req-driver', request);

    ctrl.resolveApproval('req-driver', { approved: true });
    await promise;

    ctrl.destroy();
  });

  it('should track pending approvals via hasPendingApprovals and getPendingApprovals', () => {
    const ctrl = createController();

    expect(ctrl.hasPendingApprovals()).toBe(false);
    expect(ctrl.getPendingApprovals()).toEqual([]);

    void ctrl.waitForApproval('req-a', makeRequest('tool-a'));
    void ctrl.waitForApproval('req-b', makeRequest('tool-b'));

    expect(ctrl.hasPendingApprovals()).toBe(true);
    const pending = ctrl.getPendingApprovals();
    expect(pending).toHaveLength(2);
    expect(pending[0].requestId).toBe('req-a');
    expect(pending[1].requestId).toBe('req-b');

    ctrl.destroy();
  });

  it('should expose idFactory that generates unique IDs', () => {
    const customFactory = jest.fn(() => 'custom-id');
    const ctrl = createController({ approvalIdFactory: customFactory });

    const factory = ctrl.idFactory;
    const id = factory(makeRequest());

    expect(customFactory).toHaveBeenCalled();
    expect(id).toBe('custom-id');

    ctrl.destroy();
  });

  it('should provide a default idFactory when none is given', () => {
    const ctrl = createController();

    const factory = ctrl.idFactory;
    const id = factory(makeRequest());
    expect(typeof id).toBe('string');
    expect(id.length).toBeGreaterThan(0);

    ctrl.destroy();
  });

  it('destroy should resolve all pending as not approved', async () => {
    const ctrl = createController();
    const promise = ctrl.waitForApproval('req-destroy', makeRequest());

    ctrl.destroy();

    const result = await promise;
    expect(result.approved).toBe(false);
  });
});
