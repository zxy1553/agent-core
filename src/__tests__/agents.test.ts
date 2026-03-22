/**
 * @fileoverview Tests for Agent Definitions (Declarative)
 */

import { describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as os from 'node:os';
import {
  parseAgentMarkdown,
  loadAgentsFromDirectory,
  loadAllAgents,
  getAgent,
  applyAgentConfig,
  AgentDefinition,
  AgentLoadError,
  AGENT_NAME_REGEX,
} from '../agents';

describe('agents', () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-core-agents-'));
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  describe('AGENT_NAME_REGEX', () => {
    it('should match valid agent names', () => {
      expect(AGENT_NAME_REGEX.test('code-reviewer')).toBe(true);
      expect(AGENT_NAME_REGEX.test('my_agent')).toBe(true);
      expect(AGENT_NAME_REGEX.test('agent123')).toBe(true);
      expect(AGENT_NAME_REGEX.test('a')).toBe(true);
    });

    it('should reject invalid agent names', () => {
      expect(AGENT_NAME_REGEX.test('Code-Reviewer')).toBe(false); // uppercase
      expect(AGENT_NAME_REGEX.test('my agent')).toBe(false); // space
      expect(AGENT_NAME_REGEX.test('agent.name')).toBe(false); // dot
      expect(AGENT_NAME_REGEX.test('')).toBe(false); // empty
    });
  });

  describe('parseAgentMarkdown', () => {
    it('should parse a valid markdown agent file with minimal frontmatter', async () => {
      const content = `---
name: test-agent
description: A test agent
---
You are a test agent.`;

      const result = await parseAgentMarkdown(content);
      expect(result).toHaveLength(1);
      expect(result[0]).toMatchObject({
        name: 'test-agent',
        description: 'A test agent',
        systemPrompt: 'You are a test agent.',
      });
    });

    it('should parse frontmatter with all optional fields', async () => {
      const content = `---
name: complex-agent
description: A complex agent
model: claude-sonnet
temperature: 0.7
tools:
  read_file: true
  write_file: false
  grep_search: true
maxTurns: 10
timeoutMinutes: 5
mode: subagent
---
System prompt content.`;

      const result = await parseAgentMarkdown(content);
      expect(result).toHaveLength(1);
      expect(result[0]).toMatchObject({
        name: 'complex-agent',
        description: 'A complex agent',
        model: 'claude-sonnet',
        temperature: 0.7,
        tools: {
          read_file: true,
          write_file: false,
          grep_search: true,
        },
        maxTurns: 10,
        timeoutMinutes: 5,
        mode: 'subagent',
        systemPrompt: 'System prompt content.',
      });
    });

    it('should throw AgentLoadError if frontmatter is missing', async () => {
      const content = 'Just some markdown content.';
      await expect(parseAgentMarkdown(content)).rejects.toThrow(AgentLoadError);
      await expect(parseAgentMarkdown(content)).rejects.toThrow(
        'Missing mandatory YAML frontmatter',
      );
    });

    it('should throw AgentLoadError if name is missing', async () => {
      const content = `---
description: Missing name
---
System prompt`;
      await expect(parseAgentMarkdown(content)).rejects.toThrow(AgentLoadError);
      await expect(parseAgentMarkdown(content)).rejects.toThrow(
        'name',
      );
    });

    it('should throw AgentLoadError if description is missing', async () => {
      const content = `---
name: missing-description
---
System prompt`;
      await expect(parseAgentMarkdown(content)).rejects.toThrow(AgentLoadError);
      await expect(parseAgentMarkdown(content)).rejects.toThrow(
        'description',
      );
    });

    it('should throw AgentLoadError for invalid agent name', async () => {
      const content = `---
name: Invalid Name
description: Invalid name
---
System prompt`;
      await expect(parseAgentMarkdown(content)).rejects.toThrow(AgentLoadError);
      await expect(parseAgentMarkdown(content)).rejects.toThrow(
        'Invalid agent name',
      );
    });

    it('should throw AgentLoadError for invalid temperature', async () => {
      const content = `---
name: bad-temp
description: Bad temperature
temperature: 3.0
---
System prompt`;
      await expect(parseAgentMarkdown(content)).rejects.toThrow(AgentLoadError);
      await expect(parseAgentMarkdown(content)).rejects.toThrow('temperature');
    });

    it('should throw AgentLoadError for invalid YAML', async () => {
      const content = `---
name: [invalid yaml
description: test
---
System prompt`;
      await expect(parseAgentMarkdown(content)).rejects.toThrow(AgentLoadError);
      await expect(parseAgentMarkdown(content)).rejects.toThrow('YAML');
    });

    it('should trim system prompt whitespace', async () => {
      const content = `---
name: trim-test
description: Trim test
---

  You are a test agent.  

`;
      const result = await parseAgentMarkdown(content);
      expect(result[0].systemPrompt).toBe('You are a test agent.');
    });

    it('should handle empty system prompt', async () => {
      const content = `---
name: empty-prompt
description: Empty prompt
---
`;
      const result = await parseAgentMarkdown(content);
      expect(result[0].systemPrompt).toBe('');
    });
  });

  describe('loadAgentsFromDirectory', () => {
    it('should load agents from a directory', async () => {
      await fs.writeFile(
        path.join(tempDir, 'reviewer.md'),
        `---
name: reviewer
description: Code reviewer
---
You review code.`,
      );
      await fs.writeFile(
        path.join(tempDir, 'planner.md'),
        `---
name: planner
description: Task planner
---
You plan tasks.`,
      );

      const result = await loadAgentsFromDirectory(tempDir);
      expect(result.agents).toHaveLength(2);
      expect(result.errors).toHaveLength(0);
      expect(result.agents.map((a) => a.name).sort()).toEqual([
        'planner',
        'reviewer',
      ]);
    });

    it('should skip files starting with underscore', async () => {
      await fs.writeFile(
        path.join(tempDir, '_disabled.md'),
        `---
name: disabled
description: Disabled
---
Disabled agent`,
      );
      await fs.writeFile(
        path.join(tempDir, 'active.md'),
        `---
name: active
description: Active
---
Active agent`,
      );

      const result = await loadAgentsFromDirectory(tempDir);
      expect(result.agents).toHaveLength(1);
      expect(result.agents[0].name).toBe('active');
    });

    it('should only load .md files', async () => {
      await fs.writeFile(
        path.join(tempDir, 'agent.md'),
        `---
name: md-agent
description: MD agent
---
MD agent`,
      );
      await fs.writeFile(
        path.join(tempDir, 'agent.txt'),
        'Not a markdown file',
      );

      const result = await loadAgentsFromDirectory(tempDir);
      expect(result.agents).toHaveLength(1);
      expect(result.agents[0].name).toBe('md-agent');
    });

    it('should return errors for invalid files without throwing', async () => {
      await fs.writeFile(
        path.join(tempDir, 'invalid.md'),
        'No frontmatter here',
      );
      await fs.writeFile(
        path.join(tempDir, 'valid.md'),
        `---
name: valid
description: Valid
---
Valid agent`,
      );

      const result = await loadAgentsFromDirectory(tempDir);
      expect(result.agents).toHaveLength(1);
      expect(result.agents[0].name).toBe('valid');
      expect(result.errors).toHaveLength(1);
      expect(result.errors[0]).toBeInstanceOf(AgentLoadError);
    });

    it('should return empty result for non-existent directory', async () => {
      const result = await loadAgentsFromDirectory(
        path.join(tempDir, 'nonexistent'),
      );
      expect(result.agents).toHaveLength(0);
      expect(result.errors).toHaveLength(0);
    });

    it('should include sourcePath in agent definition', async () => {
      const filePath = path.join(tempDir, 'sourced.md');
      await fs.writeFile(
        filePath,
        `---
name: sourced
description: Has source
---
Agent with source`,
      );

      const result = await loadAgentsFromDirectory(tempDir);
      expect(result.agents[0].sourcePath).toBe(filePath);
    });
  });

  describe('loadAllAgents', () => {
    it('should merge agents from multiple locations', async () => {
      // Create user-level agent
      const userDir = path.join(tempDir, 'user');
      await fs.mkdir(userDir, { recursive: true });
      await fs.writeFile(
        path.join(userDir, 'user-agent.md'),
        `---
name: user-agent
description: User level
---
User agent`,
      );

      // Create project-level agent
      const projectDir = path.join(tempDir, 'project');
      await fs.mkdir(projectDir, { recursive: true });
      await fs.writeFile(
        path.join(projectDir, 'project-agent.md'),
        `---
name: project-agent
description: Project level
---
Project agent`,
      );

      const result = await loadAllAgents({
        userAgentsDir: userDir,
        projectAgentsDir: projectDir,
        configAgents: undefined,
      });

      expect(result.agents).toHaveLength(2);
      expect(result.agents.map((a) => a.name).sort()).toEqual([
        'project-agent',
        'user-agent',
      ]);
    });

    it('should override user-level agent with project-level agent by name', async () => {
      const userDir = path.join(tempDir, 'user');
      await fs.mkdir(userDir, { recursive: true });
      await fs.writeFile(
        path.join(userDir, 'reviewer.md'),
        `---
name: reviewer
description: User reviewer
model: claude-haiku
---
User reviewer`,
      );

      const projectDir = path.join(tempDir, 'project');
      await fs.mkdir(projectDir, { recursive: true });
      await fs.writeFile(
        path.join(projectDir, 'reviewer.md'),
        `---
name: reviewer
description: Project reviewer
model: claude-sonnet
---
Project reviewer`,
      );

      const result = await loadAllAgents({
        userAgentsDir: userDir,
        projectAgentsDir: projectDir,
        configAgents: undefined,
      });

      expect(result.agents).toHaveLength(1);
      expect(result.agents[0].description).toBe('Project reviewer');
      expect(result.agents[0].model).toBe('claude-sonnet');
    });

    it('should override file-based agents with config agents', async () => {
      const projectDir = path.join(tempDir, 'project');
      await fs.mkdir(projectDir, { recursive: true });
      await fs.writeFile(
        path.join(projectDir, 'reviewer.md'),
        `---
name: reviewer
description: File reviewer
model: claude-haiku
---
File reviewer`,
      );

      const configAgents: AgentDefinition[] = [
        {
          name: 'reviewer',
          description: 'Config reviewer',
          model: 'claude-sonnet',
          systemPrompt: 'Config reviewer',
        },
      ];

      const result = await loadAllAgents({
        userAgentsDir: undefined,
        projectAgentsDir: projectDir,
        configAgents,
      });

      expect(result.agents).toHaveLength(1);
      expect(result.agents[0].description).toBe('Config reviewer');
      expect(result.agents[0].model).toBe('claude-sonnet');
    });

    it('should handle empty directories gracefully', async () => {
      const result = await loadAllAgents({
        userAgentsDir: undefined,
        projectAgentsDir: undefined,
        configAgents: undefined,
      });

      expect(result.agents).toHaveLength(0);
      expect(result.errors).toHaveLength(0);
    });
  });

  describe('getAgent', () => {
    it('should return agent by name', async () => {
      const projectDir = path.join(tempDir, 'project');
      await fs.mkdir(projectDir, { recursive: true });
      await fs.writeFile(
        path.join(projectDir, 'reviewer.md'),
        `---
name: reviewer
description: Code reviewer
---
You review code.`,
      );

      const agent = await getAgent('reviewer', {
        projectAgentsDir: projectDir,
      });

      expect(agent).toBeDefined();
      expect(agent?.name).toBe('reviewer');
      expect(agent?.description).toBe('Code reviewer');
    });

    it('should return undefined for non-existent agent', async () => {
      const agent = await getAgent('nonexistent', {
        projectAgentsDir: undefined,
      });
      expect(agent).toBeUndefined();
    });
  });

  describe('applyAgentConfig', () => {
    it('should apply model override', () => {
      const agent: AgentDefinition = {
        name: 'test',
        description: 'Test',
        model: 'claude-sonnet',
      };

      const result = applyAgentConfig(agent, { model: 'gpt-4o' });
      expect(result.model).toBe('claude-sonnet');
    });

    it('should keep original model if agent has no override', () => {
      const agent: AgentDefinition = {
        name: 'test',
        description: 'Test',
      };

      const result = applyAgentConfig(agent, { model: 'gpt-4o' });
      expect(result.model).toBe('gpt-4o');
    });

    it('should apply temperature override', () => {
      const agent: AgentDefinition = {
        name: 'test',
        description: 'Test',
        temperature: 0.5,
      };

      const result = applyAgentConfig(agent, { temperature: 1.0 });
      expect(result.temperature).toBe(0.5);
    });

    it('should filter tools based on agent tools config', () => {
      const agent: AgentDefinition = {
        name: 'test',
        description: 'Test',
        tools: {
          read_file: true,
          write_file: false,
          grep_search: true,
        },
      };

      const result = applyAgentConfig(agent, {
        tools: ['read_file', 'write_file', 'grep_search', 'execute_command'],
      });

      expect(result.tools).toEqual(['read_file', 'grep_search']);
    });

    it('should keep all tools if agent has no tools config', () => {
      const agent: AgentDefinition = {
        name: 'test',
        description: 'Test',
      };

      const result = applyAgentConfig(agent, {
        tools: ['read_file', 'write_file'],
      });

      expect(result.tools).toEqual(['read_file', 'write_file']);
    });

    it('should include system prompt in result', () => {
      const agent: AgentDefinition = {
        name: 'test',
        description: 'Test',
        systemPrompt: 'You are a test agent.',
      };

      const result = applyAgentConfig(agent, {});
      expect(result.systemPrompt).toBe('You are a test agent.');
    });

    it('should apply maxTurns override', () => {
      const agent: AgentDefinition = {
        name: 'test',
        description: 'Test',
        maxTurns: 10,
      };

      const result = applyAgentConfig(agent, { maxTurns: 20 });
      expect(result.maxTurns).toBe(10);
    });

    it('should apply timeoutMinutes override', () => {
      const agent: AgentDefinition = {
        name: 'test',
        description: 'Test',
        timeoutMinutes: 5,
      };

      const result = applyAgentConfig(agent, { timeoutMinutes: 10 });
      expect(result.timeoutMinutes).toBe(5);
    });
  });

  describe('AgentLoadError', () => {
    it('should format error message correctly', () => {
      const error = new AgentLoadError('/path/to/agent.md', 'Invalid format');
      expect(error.message).toBe('Failed to load agent from /path/to/agent.md: Invalid format');
      expect(error.filePath).toBe('/path/to/agent.md');
      expect(error.reason).toBe('Invalid format');
    });
  });
});
