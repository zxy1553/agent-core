/**
 * Collaboration Modes tests -- Feature 47
 *
 * TDD Red phase: tests define expected behavior before implementation.
 * Covers AC-47.1 through AC-47.15.
 */

import {
  getMode,
  getModePermissionRules,
  PLAN_MODE,
  CODE_MODE,
  EXECUTE_MODE,
  BUILTIN_MODES,
  type CollaborationMode,
  type CollaborationModeId,
} from '../modes';
import type { PermissionRule } from '../permissions';
import { evaluatePermission } from '../permissions';
import { assemblePromptMessages, createPromptContext } from '../prompt';
import type { ToolDefinition } from '../types';
import { ConfigSchema } from '../config';

// ============================================================================
// Helpers
// ============================================================================

function makeMockTool(name: string, description: string): ToolDefinition {
  return {
    name,
    description,
    parameters: {
      type: 'object',
      properties: { input: { type: 'string', description: 'test input' } },
      required: ['input'],
    },
    execute: async () => 'mock result',
  };
}

// List of mutating tool names that plan mode should deny
const MUTATING_TOOLS = [
  'write_file', 'edit_file', 'multi_edit', 'apply_patch',
  'delete_file', 'execute_command',
];

// List of read-only tool names that plan mode should allow
const READONLY_TOOLS = [
  'read_file', 'list_dir', 'grep_search', 'search_files',
  'web_search', 'web_fetch', 'view_image', 'update_plan',
];

// ============================================================================
// AC-47.1: CollaborationMode type and three built-in presets are defined
// ============================================================================

describe('AC-47.1: Built-in presets exist', () => {
  it('should export PLAN_MODE preset', () => {
    expect(PLAN_MODE).toBeDefined();
    expect(PLAN_MODE.id).toBe('plan');
    expect(PLAN_MODE.name).toBeTruthy();
    expect(PLAN_MODE.instructions).toBeTruthy();
    expect(PLAN_MODE.permissionOverrides).toBeDefined();
    expect(Array.isArray(PLAN_MODE.permissionOverrides)).toBe(true);
  });

  it('should export CODE_MODE preset', () => {
    expect(CODE_MODE).toBeDefined();
    expect(CODE_MODE.id).toBe('code');
    expect(CODE_MODE.name).toBeTruthy();
  });

  it('should export EXECUTE_MODE preset', () => {
    expect(EXECUTE_MODE).toBeDefined();
    expect(EXECUTE_MODE.id).toBe('execute');
    expect(EXECUTE_MODE.name).toBeTruthy();
    expect(EXECUTE_MODE.instructions).toBeTruthy();
    expect(EXECUTE_MODE.permissionOverrides).toBeDefined();
  });

  it('should export BUILTIN_MODES map with all three modes', () => {
    expect(BUILTIN_MODES).toBeDefined();
    expect(BUILTIN_MODES.get('plan')).toBe(PLAN_MODE);
    expect(BUILTIN_MODES.get('code')).toBe(CODE_MODE);
    expect(BUILTIN_MODES.get('execute')).toBe(EXECUTE_MODE);
    expect(BUILTIN_MODES.size).toBe(3);
  });
});

// ============================================================================
// AC-47.2: getMode(id) returns the correct preset
// ============================================================================

describe('AC-47.2: getMode returns correct preset', () => {
  it('should return PLAN_MODE for "plan"', () => {
    expect(getMode('plan')).toBe(PLAN_MODE);
  });

  it('should return CODE_MODE for "code"', () => {
    expect(getMode('code')).toBe(CODE_MODE);
  });

  it('should return EXECUTE_MODE for "execute"', () => {
    expect(getMode('execute')).toBe(EXECUTE_MODE);
  });

  it('should throw for unknown mode id', () => {
    expect(() => getMode('unknown' as CollaborationModeId)).toThrow();
  });
});

// ============================================================================
// AC-47.3: getMode() returns 'execute' as default
// ============================================================================

describe('AC-47.3: getMode default is execute', () => {
  it('should return EXECUTE_MODE when no id is specified', () => {
    expect(getMode()).toBe(EXECUTE_MODE);
  });

  it('should return EXECUTE_MODE when undefined is passed', () => {
    expect(getMode(undefined)).toBe(EXECUTE_MODE);
  });
});

// ============================================================================
// AC-47.4: Plan mode permissionOverrides deny all mutating tools
// ============================================================================

describe('AC-47.4: Plan mode denies mutating tools', () => {
  for (const toolName of MUTATING_TOOLS) {
    it(`should deny ${toolName} via plan mode overrides`, () => {
      const result = evaluatePermission(
        toolName,
        { command: 'test' },
        PLAN_MODE.permissionOverrides,
      );
      expect(result).toBe('deny');
    });
  }
});

// ============================================================================
// AC-47.5: Plan mode permissionOverrides allow read-only tools
// ============================================================================

describe('AC-47.5: Plan mode allows read-only tools', () => {
  for (const toolName of READONLY_TOOLS) {
    it(`should allow ${toolName} via plan mode overrides`, () => {
      const result = evaluatePermission(
        toolName,
        {},
        PLAN_MODE.permissionOverrides,
      );
      expect(result).toBe('allow');
    });
  }
});

// ============================================================================
// AC-47.6: Execute mode permissionOverrides allow all tools
// ============================================================================

describe('AC-47.6: Execute mode allows all tools', () => {
  it('should allow any tool via execute mode overrides', () => {
    expect(evaluatePermission('write_file', {}, EXECUTE_MODE.permissionOverrides)).toBe('allow');
    expect(evaluatePermission('execute_command', { command: 'rm -rf /' }, EXECUTE_MODE.permissionOverrides)).toBe('allow');
    expect(evaluatePermission('read_file', {}, EXECUTE_MODE.permissionOverrides)).toBe('allow');
    expect(evaluatePermission('some_unknown_tool', {}, EXECUTE_MODE.permissionOverrides)).toBe('allow');
  });
});

// ============================================================================
// AC-47.7: Code mode has no permission overrides
// ============================================================================

describe('AC-47.7: Code mode has empty permission overrides', () => {
  it('should have an empty permissionOverrides array', () => {
    expect(CODE_MODE.permissionOverrides).toEqual([]);
  });

  it('should return null for any tool (fall through to user rules)', () => {
    expect(evaluatePermission('write_file', {}, CODE_MODE.permissionOverrides)).toBeNull();
    expect(evaluatePermission('read_file', {}, CODE_MODE.permissionOverrides)).toBeNull();
  });
});

// ============================================================================
// AC-47.8: getModePermissionRules combines mode + user rules
// ============================================================================

describe('AC-47.8: getModePermissionRules merges rules correctly', () => {
  const userRules: PermissionRule[] = [
    { toolName: 'execute_command', commandPrefix: 'git ', decision: 'allow' },
    { toolName: '*', decision: 'ask' },
  ];

  it('should prepend plan mode overrides before user rules', () => {
    const combined = getModePermissionRules('plan', userRules);
    // Plan mode overrides come first, then user rules
    expect(combined.length).toBeGreaterThan(userRules.length);
    // The last rules should be the user rules
    const tail = combined.slice(-userRules.length);
    expect(tail).toEqual(userRules);
  });

  it('should return only user rules for code mode (empty overrides)', () => {
    const combined = getModePermissionRules('code', userRules);
    expect(combined).toEqual(userRules);
  });

  it('should prepend execute mode override before user rules', () => {
    const combined = getModePermissionRules('execute', userRules);
    // Execute has a wildcard allow-all that should match before user rules
    expect(combined.length).toBe(userRules.length + 1);
    expect(combined[0]).toEqual({ toolName: '*', decision: 'allow' });
  });

  it('should return just mode overrides when no user rules provided', () => {
    const combined = getModePermissionRules('plan');
    expect(combined).toEqual(PLAN_MODE.permissionOverrides);
  });

  it('should return just mode overrides when user rules is empty array', () => {
    const combined = getModePermissionRules('plan', []);
    expect(combined).toEqual(PLAN_MODE.permissionOverrides);
  });
});

// ============================================================================
// AC-47.9: Plan mode instructions contain proposed_plan guidance
// ============================================================================

describe('AC-47.9: Plan mode instructions content', () => {
  it('should contain proposed_plan block guidance', () => {
    expect(PLAN_MODE.instructions).toContain('<proposed_plan>');
  });

  it('should mention read-only / non-mutating', () => {
    expect(PLAN_MODE.instructions.toLowerCase()).toMatch(/read[- ]only|non[- ]mutating/);
  });

  it('should mention the 3-phase pattern', () => {
    // Ground / Intent / Implementation phases
    expect(PLAN_MODE.instructions).toContain('Phase');
  });
});

// ============================================================================
// AC-47.10: Execute mode instructions contain assumptions-first guidance
// ============================================================================

describe('AC-47.10: Execute mode instructions content', () => {
  it('should mention assumptions', () => {
    expect(EXECUTE_MODE.instructions.toLowerCase()).toContain('assumption');
  });

  it('should mention autonomous / independent execution', () => {
    expect(EXECUTE_MODE.instructions.toLowerCase()).toMatch(/autonomous|independent/);
  });

  it('should mention progress reporting', () => {
    expect(EXECUTE_MODE.instructions.toLowerCase()).toContain('progress');
  });
});

// ============================================================================
// AC-47.11: Config schema accepts optional mode field
// ============================================================================

describe('AC-47.11: Config schema mode field', () => {
  it('should accept valid mode values', () => {
    expect(ConfigSchema.safeParse({ mode: 'plan' }).success).toBe(true);
    expect(ConfigSchema.safeParse({ mode: 'code' }).success).toBe(true);
    expect(ConfigSchema.safeParse({ mode: 'execute' }).success).toBe(true);
  });

  it('should reject invalid mode values', () => {
    expect(ConfigSchema.safeParse({ mode: 'invalid' }).success).toBe(false);
    expect(ConfigSchema.safeParse({ mode: 123 }).success).toBe(false);
  });

  it('should accept config without mode (optional)', () => {
    expect(ConfigSchema.safeParse({}).success).toBe(true);
  });
});

// ============================================================================
// AC-47.13: assemblePromptMessages includes collaboration_mode section
// ============================================================================

describe('AC-47.13: Prompt includes collaboration_mode section', () => {
  it('should include collaboration_mode section when modeInstructions is provided', () => {
    const ctx = createPromptContext([], {
      modeInstructions: 'You are in plan mode. Do not modify files.',
    });
    const messages = assemblePromptMessages('base instructions', ctx);
    const allContent = messages.map((m) => m.content).join('\n');

    expect(allContent).toContain('<collaboration_mode>');
    expect(allContent).toContain('</collaboration_mode>');
    expect(allContent).toContain('You are in plan mode');
  });

  it('should NOT include collaboration_mode section when modeInstructions is empty', () => {
    const ctx = createPromptContext([], {
      modeInstructions: '',
    });
    const messages = assemblePromptMessages('base instructions', ctx);
    const allContent = messages.map((m) => m.content).join('\n');

    expect(allContent).not.toContain('<collaboration_mode>');
  });

  it('should NOT include collaboration_mode section when modeInstructions is undefined', () => {
    const ctx = createPromptContext([], {});
    const messages = assemblePromptMessages('base instructions', ctx);
    const allContent = messages.map((m) => m.content).join('\n');

    expect(allContent).not.toContain('<collaboration_mode>');
  });
});

// ============================================================================
// AC-47.14: collaboration_mode section has priority 5 (before environment)
// ============================================================================

describe('AC-47.14: collaboration_mode appears before environment_context', () => {
  it('should place collaboration_mode before environment_context', () => {
    const ctx = createPromptContext([], {
      modeInstructions: 'Plan mode instructions here.',
    });
    const messages = assemblePromptMessages('base', ctx);
    const allContent = messages.map((m) => m.content).join('\n');

    const modeIdx = allContent.indexOf('<collaboration_mode>');
    const envIdx = allContent.indexOf('<environment_context>');

    expect(modeIdx).toBeGreaterThan(-1);
    expect(envIdx).toBeGreaterThan(-1);
    expect(modeIdx).toBeLessThan(envIdx);
  });
});

// ============================================================================
// AC-47.15: Integration -- plan mode blocks writes via combined rules
// ============================================================================

describe('AC-47.15: Integration -- combined permission rules', () => {
  it('should deny write_file even if user rules allow it, because plan mode overrides come first', () => {
    const userRules: PermissionRule[] = [
      { toolName: 'write_file', decision: 'allow' },
    ];
    const combined = getModePermissionRules('plan', userRules);
    // Plan mode deny-all wildcard should match before user's allow
    const result = evaluatePermission('write_file', {}, combined);
    expect(result).toBe('deny');
  });

  it('should allow read_file in plan mode regardless of user rules', () => {
    const userRules: PermissionRule[] = [
      { toolName: '*', decision: 'deny' },
    ];
    const combined = getModePermissionRules('plan', userRules);
    // Plan mode explicit read_file allow should match first
    const result = evaluatePermission('read_file', {}, combined);
    expect(result).toBe('allow');
  });

  it('should allow everything in execute mode even if user rules deny', () => {
    const userRules: PermissionRule[] = [
      { toolName: '*', decision: 'deny' },
    ];
    const combined = getModePermissionRules('execute', userRules);
    const result = evaluatePermission('execute_command', { command: 'rm -rf /' }, combined);
    expect(result).toBe('allow');
  });

  it('should fall through to user rules in code mode', () => {
    const userRules: PermissionRule[] = [
      { toolName: 'write_file', decision: 'ask' },
      { toolName: '*', decision: 'allow' },
    ];
    const combined = getModePermissionRules('code', userRules);
    expect(evaluatePermission('write_file', {}, combined)).toBe('ask');
    expect(evaluatePermission('read_file', {}, combined)).toBe('allow');
  });
});
