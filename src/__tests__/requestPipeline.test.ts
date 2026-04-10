import {
  collectContextSources,
  type ContextSourceCollection,
  type ContextSourceInput,
} from '../requestPipeline';

describe('collectContextSources', () => {
  function makeInput(overrides: Partial<ContextSourceInput> = {}): ContextSourceInput {
    return {
      cwd: '/test/project',
      projectInstructions: null,
      skills: [],
      userMemory: null,
      repoMap: null,
      pluginContext: null,
      modeInstructions: null,
      ...overrides,
    };
  }

  test('empty input returns empty sources with correct counts', () => {
    const result = collectContextSources(makeInput());
    expect(result.sources).toEqual([]);
    expect(result.totalSources).toBe(0);
    expect(result.includedSources).toEqual([]);
    expect(result.omittedSources).toEqual([]);
  });

  test('includes project instructions when present', () => {
    const result = collectContextSources(makeInput({
      projectInstructions: 'Follow the coding guidelines.',
    }));
    expect(result.sources.length).toBe(1);
    expect(result.sources[0]!.kind).toBe('project_instructions');
    expect(result.sources[0]!.content).toBe('Follow the coding guidelines.');
    expect(result.includedSources).toContain('project_instructions');
  });

  test('includes all context sources in priority order', () => {
    const result = collectContextSources(makeInput({
      projectInstructions: 'project docs',
      repoMap: 'repo map text',
      userMemory: 'memory content',
      pluginContext: 'plugin context',
      modeInstructions: 'mode instructions',
    }));
    expect(result.totalSources).toBe(5);
    const kinds = result.sources.map(s => s.kind);
    expect(kinds.indexOf('repo_map')).toBeLessThan(kinds.indexOf('project_instructions'));
    expect(kinds.indexOf('project_instructions')).toBeLessThan(kinds.indexOf('user_memory'));
  });

  test('omits blank/whitespace-only sources', () => {
    const result = collectContextSources(makeInput({
      projectInstructions: '   ',
      repoMap: 'actual content',
    }));
    expect(result.totalSources).toBe(1);
    expect(result.includedSources).toEqual(['repo_map']);
    expect(result.omittedSources).toContain('project_instructions');
  });

  test('skills are collected as a single source', () => {
    const result = collectContextSources(makeInput({
      skills: [
        { name: 'test-skill', description: 'A test skill', content: 'skill content' } as any,
      ],
    }));
    expect(result.sources.length).toBe(1);
    expect(result.sources[0]!.kind).toBe('skills');
  });
});
