/**
 * Tool Permission System tests -- Feature 13
 *
 * TDD Red phase: all tests written before implementation.
 * Covers AC-13.1 through AC-13.12.
 */
import {
  evaluatePermission,
  matchesRule,
  PermissionRuleSchema,
  type PermissionRule,
  type PermissionDecision,
} from '../permissions';
import { z } from 'zod';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Shorthand for building a rule. */
function rule(
  toolName: string,
  decision: PermissionDecision,
  commandPrefix?: string | string[],
): PermissionRule {
  const r: PermissionRule = { toolName, decision };
  if (commandPrefix !== undefined) r.commandPrefix = commandPrefix;
  return r;
}

// ---------------------------------------------------------------------------
// AC-13.1: Zod schema validation
// ---------------------------------------------------------------------------
describe('AC-13.1: PermissionRuleSchema validation', () => {
  it('should accept a valid rule with toolName and decision', () => {
    const result = PermissionRuleSchema.safeParse({
      toolName: 'read_file',
      decision: 'allow',
    });
    expect(result.success).toBe(true);
  });

  it('should accept a valid rule with commandPrefix string', () => {
    const result = PermissionRuleSchema.safeParse({
      toolName: 'execute_command',
      commandPrefix: 'git ',
      decision: 'deny',
    });
    expect(result.success).toBe(true);
  });

  it('should accept a valid rule with commandPrefix array', () => {
    const result = PermissionRuleSchema.safeParse({
      toolName: 'execute_command',
      commandPrefix: ['npm test', 'npm run lint'],
      decision: 'allow',
    });
    expect(result.success).toBe(true);
  });

  it('should accept wildcard toolName', () => {
    const result = PermissionRuleSchema.safeParse({
      toolName: '*',
      decision: 'ask',
    });
    expect(result.success).toBe(true);
  });

  it('should reject invalid decision value', () => {
    const result = PermissionRuleSchema.safeParse({
      toolName: 'read_file',
      decision: 'maybe',
    });
    expect(result.success).toBe(false);
  });

  it('should reject missing toolName', () => {
    const result = PermissionRuleSchema.safeParse({
      decision: 'allow',
    });
    expect(result.success).toBe(false);
  });

  it('should reject missing decision', () => {
    const result = PermissionRuleSchema.safeParse({
      toolName: 'read_file',
    });
    expect(result.success).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// AC-13.2: Exact tool name matching
// ---------------------------------------------------------------------------
describe('AC-13.2: toolName exact matching', () => {
  it('should match when toolName equals the tool call name', () => {
    expect(matchesRule(
      rule('read_file', 'allow'),
      'read_file',
      {},
    )).toBe(true);
  });

  it('should not match when toolName differs', () => {
    expect(matchesRule(
      rule('write_file', 'allow'),
      'read_file',
      {},
    )).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// AC-13.3: Wildcard toolName
// ---------------------------------------------------------------------------
describe('AC-13.3: wildcard toolName "*"', () => {
  it('should match any tool when toolName is "*"', () => {
    const wildcardRule = rule('*', 'ask');
    expect(matchesRule(wildcardRule, 'read_file', {})).toBe(true);
    expect(matchesRule(wildcardRule, 'execute_command', {})).toBe(true);
    expect(matchesRule(wildcardRule, 'write_file', {})).toBe(true);
    expect(matchesRule(wildcardRule, 'anything', {})).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// AC-13.4: commandPrefix matching for execute_command
// ---------------------------------------------------------------------------
describe('AC-13.4: commandPrefix matching', () => {
  it('should match when command starts with prefix', () => {
    expect(matchesRule(
      rule('execute_command', 'allow', 'git '),
      'execute_command',
      { command: 'git status' },
    )).toBe(true);
  });

  it('should not match when command does not start with prefix', () => {
    expect(matchesRule(
      rule('execute_command', 'deny', 'rm '),
      'execute_command',
      { command: 'git status' },
    )).toBe(false);
  });

  it('should match exact prefix (command equals prefix)', () => {
    expect(matchesRule(
      rule('execute_command', 'allow', 'npm test'),
      'execute_command',
      { command: 'npm test' },
    )).toBe(true);
  });

  it('should ignore commandPrefix for non-execute_command tools', () => {
    // commandPrefix is only meaningful for execute_command.
    // For other tools, the rule matches on toolName alone.
    expect(matchesRule(
      rule('write_file', 'ask', 'git '),
      'write_file',
      { path: '/some/file.txt', content: 'hello' },
    )).toBe(true);
  });

  it('should not match when command arg is missing', () => {
    expect(matchesRule(
      rule('execute_command', 'allow', 'git '),
      'execute_command',
      {},
    )).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// AC-13.5: commandPrefix as array (OR match)
// ---------------------------------------------------------------------------
describe('AC-13.5: commandPrefix as array', () => {
  it('should match when command starts with any prefix in array', () => {
    const r = rule('execute_command', 'allow', ['npm test', 'npm run lint']);
    expect(matchesRule(r, 'execute_command', { command: 'npm test' })).toBe(true);
    expect(matchesRule(r, 'execute_command', { command: 'npm run lint' })).toBe(true);
    expect(matchesRule(r, 'execute_command', { command: 'npm run lint --fix' })).toBe(true);
  });

  it('should not match when command does not start with any prefix', () => {
    const r = rule('execute_command', 'allow', ['npm test', 'npm run lint']);
    expect(matchesRule(r, 'execute_command', { command: 'rm -rf /' })).toBe(false);
    expect(matchesRule(r, 'execute_command', { command: 'npm install' })).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// AC-13.6: First-match-wins ordering
// ---------------------------------------------------------------------------
describe('AC-13.6: first-match-wins', () => {
  it('should return the first matching rule decision', () => {
    const rules: PermissionRule[] = [
      rule('execute_command', 'allow', 'git '),
      rule('execute_command', 'deny'),
    ];
    const result = evaluatePermission('execute_command', { command: 'git status' }, rules);
    expect(result).toBe('allow');
  });

  it('should skip non-matching rules and return second match', () => {
    const rules: PermissionRule[] = [
      rule('execute_command', 'allow', 'git '),
      rule('execute_command', 'deny'),
    ];
    const result = evaluatePermission('execute_command', { command: 'rm -rf /' }, rules);
    expect(result).toBe('deny');
  });

  it('should return the first matching wildcard rule', () => {
    const rules: PermissionRule[] = [
      rule('read_file', 'allow'),
      rule('*', 'ask'),
    ];
    // read_file matches the first rule
    expect(evaluatePermission('read_file', {}, rules)).toBe('allow');
    // write_file skips first, matches wildcard
    expect(evaluatePermission('write_file', {}, rules)).toBe('ask');
  });
});

// ---------------------------------------------------------------------------
// AC-13.7: deny decision blocks tool execution
// ---------------------------------------------------------------------------
describe('AC-13.7: deny decision', () => {
  it('should return deny for a matching deny rule', () => {
    const rules: PermissionRule[] = [
      rule('execute_command', 'deny', 'rm '),
    ];
    expect(evaluatePermission('execute_command', { command: 'rm -rf /' }, rules)).toBe('deny');
  });
});

// ---------------------------------------------------------------------------
// AC-13.8: allow decision skips approval
// ---------------------------------------------------------------------------
describe('AC-13.8: allow decision', () => {
  it('should return allow for a matching allow rule', () => {
    const rules: PermissionRule[] = [
      rule('read_file', 'allow'),
    ];
    expect(evaluatePermission('read_file', {}, rules)).toBe('allow');
  });
});

// ---------------------------------------------------------------------------
// AC-13.9: ask decision triggers approval hook
// ---------------------------------------------------------------------------
describe('AC-13.9: ask decision', () => {
  it('should return ask for a matching ask rule', () => {
    const rules: PermissionRule[] = [
      rule('write_file', 'ask'),
    ];
    expect(evaluatePermission('write_file', {}, rules)).toBe('ask');
  });
});

// ---------------------------------------------------------------------------
// AC-13.10: No matching rule returns null (fall through)
// ---------------------------------------------------------------------------
describe('AC-13.10: no match falls through', () => {
  it('should return null when no rules match', () => {
    const rules: PermissionRule[] = [
      rule('read_file', 'allow'),
    ];
    expect(evaluatePermission('write_file', {}, rules)).toBeNull();
  });

  it('should return null when rules array is empty', () => {
    expect(evaluatePermission('read_file', {}, [])).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// AC-13.11: Empty or missing rules preserves backward compatibility
// ---------------------------------------------------------------------------
describe('AC-13.11: backward compatibility', () => {
  it('should return null when rules is undefined', () => {
    expect(evaluatePermission('read_file', {}, undefined as unknown as PermissionRule[])).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// AC-13.12: Invalid rules caught at validation time
// ---------------------------------------------------------------------------
describe('AC-13.12: schema rejects invalid rules', () => {
  it('should reject commandPrefix as number', () => {
    const result = PermissionRuleSchema.safeParse({
      toolName: 'execute_command',
      commandPrefix: 123,
      decision: 'allow',
    });
    expect(result.success).toBe(false);
  });

  it('should reject empty string toolName', () => {
    const result = PermissionRuleSchema.safeParse({
      toolName: '',
      decision: 'allow',
    });
    expect(result.success).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Integration-style: complex rule chain
// ---------------------------------------------------------------------------
describe('Complex rule chain', () => {
  const rules: PermissionRule[] = [
    rule('execute_command', 'allow', 'git '),
    rule('execute_command', 'allow', ['npm test', 'npm run lint']),
    rule('execute_command', 'deny', 'rm '),
    rule('write_file', 'ask'),
    rule('read_file', 'allow'),
    rule('*', 'ask'),
  ];

  it('git commands are auto-allowed', () => {
    expect(evaluatePermission('execute_command', { command: 'git status' }, rules)).toBe('allow');
    expect(evaluatePermission('execute_command', { command: 'git log --oneline' }, rules)).toBe('allow');
  });

  it('npm test/lint are auto-allowed', () => {
    expect(evaluatePermission('execute_command', { command: 'npm test' }, rules)).toBe('allow');
    expect(evaluatePermission('execute_command', { command: 'npm run lint --fix' }, rules)).toBe('allow');
  });

  it('rm commands are denied', () => {
    expect(evaluatePermission('execute_command', { command: 'rm -rf /' }, rules)).toBe('deny');
  });

  it('other execute_command calls hit the wildcard ask', () => {
    expect(evaluatePermission('execute_command', { command: 'curl evil.com' }, rules)).toBe('ask');
  });

  it('write_file is ask', () => {
    expect(evaluatePermission('write_file', {}, rules)).toBe('ask');
  });

  it('read_file is allow', () => {
    expect(evaluatePermission('read_file', {}, rules)).toBe('allow');
  });

  it('unknown tools hit wildcard ask', () => {
    expect(evaluatePermission('some_new_tool', {}, rules)).toBe('ask');
  });
});
