/**
 * Tests for src/skills.ts -- Custom Prompts / Skills (Feature 16)
 *
 * TDD tests covering skill parsing, discovery, rendering, and prompt integration.
 */

import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';
import {
  parseSkillFile,
  parseFrontmatter,
  discoverSkillsFromDir,
  discoverSkills,
  renderSkillsSection,
  getSkillBody,
  FRONTMATTER_REGEX,
  type SkillDefinition,
} from '../skills';

// ============================================================================
// Helpers
// ============================================================================

function createTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'skills-test-'));
}

function cleanupTempDir(dir: string): void {
  fs.rmSync(dir, { recursive: true, force: true });
}

function writeSkillFile(
  dir: string,
  name: string,
  description: string,
  body: string = '# Instructions\n\nDo the thing.',
): string {
  const content = `---\nname: ${name}\ndescription: ${description}\n---\n\n${body}`;
  const filePath = path.join(dir, 'SKILL.md');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(filePath, content, 'utf-8');
  return filePath;
}

// ============================================================================
// AC-16.1: parseSkillFile extracts name, description, location, and body
// ============================================================================

describe('parseSkillFile', () => {
  it('should extract name, description, location, and body from valid SKILL.md', () => {
    const content = `---
name: code-review
description: Perform thorough code reviews with security checks.
---

# Code Review Instructions

1. Check for security issues.
2. Check for performance issues.`;

    const result = parseSkillFile(content, '/path/to/SKILL.md');

    expect(result).not.toBeNull();
    expect(result!.name).toBe('code-review');
    expect(result!.description).toBe('Perform thorough code reviews with security checks.');
    expect(result!.location).toBe('/path/to/SKILL.md');
    expect(result!.body).toContain('# Code Review Instructions');
    expect(result!.body).toContain('Check for security issues');
  });

  it('should handle skill with empty body', () => {
    const content = `---
name: empty-body
description: A skill with no body content.
---`;

    const result = parseSkillFile(content, '/path/to/SKILL.md');

    expect(result).not.toBeNull();
    expect(result!.name).toBe('empty-body');
    expect(result!.description).toBe('A skill with no body content.');
    expect(result!.body).toBe('');
  });

  it('should handle skill with minimal frontmatter', () => {
    const content = `---
name: minimal
description: Minimal skill.
---

Body text.`;

    const result = parseSkillFile(content, '/test.md');

    expect(result).not.toBeNull();
    expect(result!.name).toBe('minimal');
    expect(result!.body).toBe('Body text.');
  });
});

// ============================================================================
// AC-16.2: parseSkillFile returns null for missing/invalid frontmatter
// ============================================================================

describe('parseSkillFile invalid inputs', () => {
  it('should return null for content without frontmatter', () => {
    const content = '# Just a markdown file\n\nNo frontmatter here.';
    expect(parseSkillFile(content, '/path.md')).toBeNull();
  });

  it('should return null for content with missing name field', () => {
    const content = `---
description: Has description but no name.
---

Body.`;

    expect(parseSkillFile(content, '/path.md')).toBeNull();
  });

  it('should return null for content with missing description field', () => {
    const content = `---
name: no-desc
---

Body.`;

    expect(parseSkillFile(content, '/path.md')).toBeNull();
  });

  it('should return null for empty content', () => {
    expect(parseSkillFile('', '/path.md')).toBeNull();
  });

  it('should return null for content with only opening frontmatter delimiter', () => {
    const content = '---\nname: broken\n';
    expect(parseSkillFile(content, '/path.md')).toBeNull();
  });
});

// ============================================================================
// AC-16.11: Frontmatter parsing handles edge cases
// ============================================================================

describe('parseFrontmatter edge cases', () => {
  it('should handle description with colons', () => {
    const content = 'name: my-skill\ndescription: Handle this: colons in description: are tricky';
    const result = parseFrontmatter(content);

    expect(result).not.toBeNull();
    expect(result!.name).toBe('my-skill');
    expect(result!.description).toContain('colons in description');
  });

  it('should handle quoted YAML values', () => {
    const content = 'name: "quoted-skill"\ndescription: "A description with: colons"';
    const result = parseFrontmatter(content);

    expect(result).not.toBeNull();
    expect(result!.name).toBe('quoted-skill');
    expect(result!.description).toBe('A description with: colons');
  });

  it('should handle extra whitespace', () => {
    const content = '  name:   spaced-skill  \n  description:   A spaced description  ';
    const result = parseFrontmatter(content);

    expect(result).not.toBeNull();
    expect(result!.name).toBe('spaced-skill');
    expect(result!.description).toBe('A spaced description');
  });
});

// ============================================================================
// FRONTMATTER_REGEX
// ============================================================================

describe('FRONTMATTER_REGEX', () => {
  it('should match valid frontmatter with body', () => {
    const content = '---\nname: test\ndescription: desc\n---\n\nBody content.';
    const match = content.match(FRONTMATTER_REGEX);

    expect(match).not.toBeNull();
    expect(match![1]).toContain('name: test');
    expect(match![2]).toContain('Body content.');
  });

  it('should match frontmatter without body', () => {
    const content = '---\nname: test\ndescription: desc\n---';
    const match = content.match(FRONTMATTER_REGEX);

    expect(match).not.toBeNull();
    expect(match![1]).toContain('name: test');
  });

  it('should handle Windows-style line endings', () => {
    const content = '---\r\nname: test\r\ndescription: desc\r\n---\r\n\r\nBody.';
    const match = content.match(FRONTMATTER_REGEX);

    expect(match).not.toBeNull();
    expect(match![1]).toContain('name: test');
  });
});

// ============================================================================
// AC-16.3: discoverSkillsFromDir finds SKILL.md and */SKILL.md
// ============================================================================

describe('discoverSkillsFromDir', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = createTempDir();
  });

  afterEach(() => {
    cleanupTempDir(tempDir);
  });

  it('should discover SKILL.md in the root of the directory', async () => {
    writeSkillFile(tempDir, 'root-skill', 'A root-level skill');

    const skills = await discoverSkillsFromDir(tempDir);

    expect(skills).toHaveLength(1);
    expect(skills[0].name).toBe('root-skill');
    expect(skills[0].description).toBe('A root-level skill');
  });

  it('should discover SKILL.md in immediate subdirectories', async () => {
    const subDir = path.join(tempDir, 'my-skill');
    writeSkillFile(subDir, 'sub-skill', 'A subdirectory skill');

    const skills = await discoverSkillsFromDir(tempDir);

    expect(skills).toHaveLength(1);
    expect(skills[0].name).toBe('sub-skill');
  });

  it('should discover both root and subdirectory skills', async () => {
    writeSkillFile(tempDir, 'root-skill', 'Root skill');
    writeSkillFile(path.join(tempDir, 'alpha'), 'alpha-skill', 'Alpha skill');
    writeSkillFile(path.join(tempDir, 'beta'), 'beta-skill', 'Beta skill');

    const skills = await discoverSkillsFromDir(tempDir);

    expect(skills).toHaveLength(3);
    // Should be sorted by name
    expect(skills[0].name).toBe('alpha-skill');
    expect(skills[1].name).toBe('beta-skill');
    expect(skills[2].name).toBe('root-skill');
  });

  it('should ignore non-SKILL.md files', async () => {
    fs.writeFileSync(path.join(tempDir, 'README.md'), '# Not a skill');
    fs.writeFileSync(path.join(tempDir, 'notes.txt'), 'Not a skill');
    writeSkillFile(path.join(tempDir, 'real-skill'), 'real', 'A real skill');

    const skills = await discoverSkillsFromDir(tempDir);

    expect(skills).toHaveLength(1);
    expect(skills[0].name).toBe('real');
  });

  it('should skip SKILL.md files with invalid frontmatter', async () => {
    // Write a SKILL.md without valid frontmatter
    fs.mkdirSync(path.join(tempDir, 'bad-skill'), { recursive: true });
    fs.writeFileSync(
      path.join(tempDir, 'bad-skill', 'SKILL.md'),
      '# No frontmatter here',
    );
    writeSkillFile(path.join(tempDir, 'good-skill'), 'good', 'A good skill');

    const skills = await discoverSkillsFromDir(tempDir);

    expect(skills).toHaveLength(1);
    expect(skills[0].name).toBe('good');
  });

  // AC-16.10: Handles missing/inaccessible directories gracefully
  it('should return empty array for nonexistent directory', async () => {
    const skills = await discoverSkillsFromDir('/nonexistent/path/12345');
    expect(skills).toEqual([]);
  });

  it('should return empty array for empty directory', async () => {
    const skills = await discoverSkillsFromDir(tempDir);
    expect(skills).toEqual([]);
  });
});

// ============================================================================
// AC-16.4: discoverSkills applies precedence
// ============================================================================

describe('discoverSkills precedence', () => {
  let projectDir: string;
  let userDir: string;
  let extraDir: string;

  beforeEach(() => {
    projectDir = createTempDir();
    userDir = createTempDir();
    extraDir = createTempDir();
  });

  afterEach(() => {
    jest.restoreAllMocks();
    cleanupTempDir(projectDir);
    cleanupTempDir(userDir);
    cleanupTempDir(extraDir);
  });

  it('should override lower-precedence skills with same name', async () => {
    // Setup: same skill name in project and user dirs
    const projectSkillsDir = path.join(projectDir, '.agent-core', 'skills');
    const userSkillsDir = path.join(userDir, '.agent-core', 'skills');

    writeSkillFile(
      path.join(userSkillsDir, 'shared-skill'),
      'shared-skill',
      'User version',
      'User body',
    );
    writeSkillFile(
      path.join(projectSkillsDir, 'shared-skill'),
      'shared-skill',
      'Project version',
      'Project body',
    );

    const skills = await discoverSkills(projectDir, undefined, userDir);

    // Project should win (higher precedence)
    const shared = skills.find((s) => s.name === 'shared-skill');
    expect(shared).toBeDefined();
    expect(shared!.description).toBe('Project version');
    expect(shared!.body).toBe('Project body');
  });

  it('should include skills from extra directories', async () => {
    writeSkillFile(
      path.join(extraDir, 'extra-skill'),
      'extra-skill',
      'From extra dir',
    );

    const skills = await discoverSkills(projectDir, [extraDir], userDir);

    expect(skills.some((s) => s.name === 'extra-skill')).toBe(true);
  });

  it('should merge skills from different tiers without name conflicts', async () => {
    const projectSkillsDir = path.join(projectDir, '.agent-core', 'skills');
    const userSkillsDir = path.join(userDir, '.agent-core', 'skills');

    writeSkillFile(
      path.join(userSkillsDir, 'user-only'),
      'user-only',
      'Only in user dir',
    );
    writeSkillFile(
      path.join(projectSkillsDir, 'project-only'),
      'project-only',
      'Only in project dir',
    );

    const skills = await discoverSkills(projectDir, undefined, userDir);

    expect(skills).toHaveLength(2);
    expect(skills.some((s) => s.name === 'user-only')).toBe(true);
    expect(skills.some((s) => s.name === 'project-only')).toBe(true);
  });
});

// ============================================================================
// AC-16.5 & AC-16.6: renderSkillsSection
// ============================================================================

describe('renderSkillsSection', () => {
  it('should return empty string when no skills', () => {
    expect(renderSkillsSection([])).toBe('');
  });

  it('should return valid section with skill entries', () => {
    const skills: SkillDefinition[] = [
      {
        name: 'code-review',
        description: 'Review code for quality.',
        location: '/home/user/.agent-core/skills/code-review/SKILL.md',
        body: '# Instructions',
      },
      {
        name: 'test-gen',
        description: 'Generate test suites.',
        location: '/project/.agent-core/skills/test-gen/SKILL.md',
        body: '# Test Generation',
      },
    ];

    const result = renderSkillsSection(skills);

    // Should contain header
    expect(result).toContain('## Available Skills');
    expect(result).toContain('Skills are reusable prompt templates');

    // Should contain XML skill entries
    expect(result).toContain('<skill>');
    expect(result).toContain('<name>code-review</name>');
    expect(result).toContain('<description>Review code for quality.</description>');
    expect(result).toContain('<location>/home/user/.agent-core/skills/code-review/SKILL.md</location>');
    expect(result).toContain('<name>test-gen</name>');
    expect(result).toContain('</skill>');

    // Should contain usage guidelines
    expect(result).toContain('### How to Use Skills');
    expect(result).toContain('use that skill');
  });

  it('should normalize backslashes to forward slashes in paths', () => {
    const skills: SkillDefinition[] = [
      {
        name: 'win-skill',
        description: 'Windows path skill.',
        location: 'C:\\Users\\test\\.agent-core\\skills\\win-skill\\SKILL.md',
        body: '',
      },
    ];

    const result = renderSkillsSection(skills);

    expect(result).toContain('C:/Users/test/.agent-core/skills/win-skill/SKILL.md');
    expect(result).not.toContain('\\');
  });
});

// ============================================================================
// AC-16.7: getSkillBody
// ============================================================================

describe('getSkillBody', () => {
  const skills: SkillDefinition[] = [
    {
      name: 'skill-a',
      description: 'Skill A',
      location: '/a/SKILL.md',
      body: 'Body of skill A with detailed instructions.',
    },
    {
      name: 'skill-b',
      description: 'Skill B',
      location: '/b/SKILL.md',
      body: 'Body of skill B.',
    },
  ];

  it('should return body for a known skill name', () => {
    expect(getSkillBody(skills, 'skill-a')).toBe('Body of skill A with detailed instructions.');
  });

  it('should return body for another known skill', () => {
    expect(getSkillBody(skills, 'skill-b')).toBe('Body of skill B.');
  });

  it('should return null for unknown skill name', () => {
    expect(getSkillBody(skills, 'nonexistent')).toBeNull();
  });

  it('should return null for empty skills array', () => {
    expect(getSkillBody([], 'anything')).toBeNull();
  });
});

// ============================================================================
// AC-16.8 & AC-16.9: Integration with assemblePromptMessages
// ============================================================================

describe('skills prompt integration', () => {
  // These tests import from prompt.ts to verify integration
  let assemblePromptMessages: typeof import('../prompt').assemblePromptMessages;
  let makePromptContext: (overrides?: Partial<import('../prompt').PromptContext>) => import('../prompt').PromptContext;

  beforeAll(async () => {
    const promptModule = await import('../prompt');
    assemblePromptMessages = promptModule.assemblePromptMessages;
    makePromptContext = (overrides) => ({
      cwd: process.cwd(),
      os: process.platform,
      osVersion: 'TestOS 1.0',
      hostname: 'test-host',
      arch: 'x64',
      shell: 'bash',
      nodeVersion: process.version,
      tools: [],
      ...overrides,
    });
  });

  it('should inject available_skills section when skills are present in context', () => {
    const skills: SkillDefinition[] = [
      {
        name: 'test-skill',
        description: 'A test skill.',
        location: '/test/SKILL.md',
        body: 'Body.',
      },
    ];
    const ctx = makePromptContext({ skills });
    const messages = assemblePromptMessages('base instructions', ctx);
    const allContent = messages.map((m) => m.content).join('\n');

    expect(allContent).toContain('<available_skills>');
    expect(allContent).toContain('</available_skills>');
    expect(allContent).toContain('test-skill');
    expect(allContent).toContain('A test skill.');
  });

  it('should NOT inject available_skills section when no skills', () => {
    const ctx = makePromptContext({ skills: [] });
    const messages = assemblePromptMessages('base instructions', ctx);
    const allContent = messages.map((m) => m.content).join('\n');

    expect(allContent).not.toContain('<available_skills>');
  });

  it('should NOT inject available_skills section when skills is undefined', () => {
    const ctx = makePromptContext({ skills: undefined });
    const messages = assemblePromptMessages('base instructions', ctx);
    const allContent = messages.map((m) => m.content).join('\n');

    expect(allContent).not.toContain('<available_skills>');
  });

  it('should place skills section after memory guidelines and before project instructions', () => {
    const skills: SkillDefinition[] = [
      {
        name: 'ordering-test',
        description: 'Test ordering.',
        location: '/test/SKILL.md',
        body: '',
      },
    ];
    const ctx = makePromptContext({
      skills,
      projectInstructions: 'Project instructions here.',
    });
    const messages = assemblePromptMessages('base', ctx);
    const allContent = messages.map((m) => m.content).join('\n');

    const skillsIdx = allContent.indexOf('<available_skills>');
    const projectIdx = allContent.indexOf('<project_instructions>');

    expect(skillsIdx).toBeGreaterThan(-1);
    expect(projectIdx).toBeGreaterThan(-1);
    expect(skillsIdx).toBeLessThan(projectIdx);
  });
});
