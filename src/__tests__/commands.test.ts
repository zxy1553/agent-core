/**
 * Tests for Custom Commands -- Feature #45
 */

import {
  discoverCommands,
  parseCommandFile,
  renderCommandPrompt,
  getAvailablePlaceholders,
  type CommandDefinition,
} from '../commands';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';

// Mock fs and os
jest.mock('fs', () => ({
  promises: {
    access: jest.fn(),
    readdir: jest.fn(),
    readFile: jest.fn(),
  },
}));

jest.mock('os', () => ({
  homedir: jest.fn(() => '/home/user'),
  userInfo: jest.fn(() => ({ username: 'testuser' })),
}));

describe('Custom Commands', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  // -------------------------------------------------------------------------
  // parseCommandFile
  // -------------------------------------------------------------------------

  describe('parseCommandFile', () => {
    it('should parse a command with full frontmatter', async () => {
      const content = `---
{
  "name": "review",
  "description": "Review code changes",
  "model": "claude-3-5-sonnet",
  "autoExecute": true
}
---
Review the following code: $ARGUMENTS`;

      (fs.promises.readFile as jest.Mock).mockResolvedValue(content);

      const result = await parseCommandFile('/path/review.md');

      expect(result).toEqual({
        name: 'review',
        description: 'Review code changes',
        prompt: 'Review the following code: $ARGUMENTS',
        model: 'claude-3-5-sonnet',
        autoExecute: true,
        sourcePath: '/path/review.md',
      });
    });

    it('should parse a command without frontmatter', async () => {
      const content = `This is a simple prompt without frontmatter.`;

      (fs.promises.readFile as jest.Mock).mockResolvedValue(content);

      const result = await parseCommandFile('/path/simple.md');

      expect(result).toEqual({
        name: 'simple',
        description: 'Custom command: simple',
        prompt: 'This is a simple prompt without frontmatter.',
        sourcePath: '/path/simple.md',
      });
    });

    it('should derive name from filename if not in frontmatter', async () => {
      const content = `---
{
  "description": "Test command"
}
---
Test prompt`;

      (fs.promises.readFile as jest.Mock).mockResolvedValue(content);

      const result = await parseCommandFile('/path/my-cmd.md');

      expect(result?.name).toBe('my-cmd');
    });

    it('should return null for invalid JSON frontmatter', async () => {
      const content = `---
{ invalid json }
---
Prompt`;

      (fs.promises.readFile as jest.Mock).mockResolvedValue(content);

      const result = await parseCommandFile('/path/invalid.md');

      expect(result).toBeNull();
    });

    it('should return null for unclosed frontmatter', async () => {
      const content = `---
{ "name": "test" }
Prompt without closing delimiter`;

      (fs.promises.readFile as jest.Mock).mockResolvedValue(content);

      const result = await parseCommandFile('/path/unclosed.md');

      expect(result).toBeNull();
    });

    it('should return null for invalid command name', async () => {
      const content = `---
{
  "name": "invalid name with spaces"
}
---
Prompt`;

      (fs.promises.readFile as jest.Mock).mockResolvedValue(content);

      const result = await parseCommandFile('/path/invalid-name.md');

      expect(result).toBeNull();
    });

    it('should return null on file read error', async () => {
      (fs.promises.readFile as jest.Mock).mockRejectedValue(
        new Error('ENOENT'),
      );

      const result = await parseCommandFile('/path/missing.md');

      expect(result).toBeNull();
    });
  });

  // -------------------------------------------------------------------------
  // renderCommandPrompt
  // -------------------------------------------------------------------------

  describe('renderCommandPrompt', () => {
    const baseCmd: CommandDefinition = {
      name: 'test',
      description: 'Test command',
      prompt: 'Hello $ARGUMENTS, from $USER at $CWD on $DATE',
      sourcePath: '/path/test.md',
    };

    it('should replace $ARGUMENTS placeholder', () => {
      const result = renderCommandPrompt(baseCmd, 'World');
      expect(result).toContain('Hello World');
    });

    it('should replace $USER placeholder', () => {
      const result = renderCommandPrompt(baseCmd, 'World', {
        user: 'alice',
      });
      expect(result).toContain('from alice');
    });

    it('should replace $CWD placeholder', () => {
      const result = renderCommandPrompt(baseCmd, 'World', {
        cwd: '/home/project',
      });
      expect(result).toContain('at /home/project');
    });

    it('should replace $DATE placeholder', () => {
      const result = renderCommandPrompt(baseCmd, 'World');
      const today = new Date().toISOString().split('T')[0];
      expect(result).toContain(`on ${today}`);
    });

    it('should append args if no $ARGUMENTS placeholder', () => {
      const cmd: CommandDefinition = {
        ...baseCmd,
        prompt: 'Just a prompt without placeholder',
      };

      const result = renderCommandPrompt(cmd, 'extra args');

      expect(result).toBe('Just a prompt without placeholder\n\nextra args');
    });

    it('should not append anything if no args and no placeholder', () => {
      const cmd: CommandDefinition = {
        ...baseCmd,
        prompt: 'Just a prompt',
      };

      const result = renderCommandPrompt(cmd, '');

      expect(result).toBe('Just a prompt');
    });

    it('should use os.userInfo when user not provided', () => {
      const result = renderCommandPrompt(baseCmd, 'World');
      expect(result).toContain('from testuser');
    });
  });

  // -------------------------------------------------------------------------
  // discoverCommands
  // -------------------------------------------------------------------------

  describe('discoverCommands', () => {
    it('should discover commands from project directory', async () => {
      // Mock user directory not existing
      (fs.promises.access as jest.Mock).mockImplementation(async (dir: string) => {
        if (dir.includes('/home/user')) {
          throw new Error('ENOENT');
        }
      });

      // Mock project directory
      (fs.promises.readdir as jest.Mock).mockResolvedValue([
        'review.md',
        'test.md',
      ]);

      const reviewContent = `---
{
  "name": "review",
  "description": "Review code"
}
---
Review: $ARGUMENTS`;

      const testContent = `---
{
  "name": "test",
  "description": "Run tests"
}
---
Test: $ARGUMENTS`;

      (fs.promises.readFile as jest.Mock).mockImplementation(
        async (filePath: string) => {
          if (filePath.includes('review.md')) return reviewContent;
          if (filePath.includes('test.md')) return testContent;
          throw new Error('ENOENT');
        },
      );

      const result = await discoverCommands('/project', '/home/user');

      expect(result).toHaveLength(2);
      expect(result.map((c) => c.name).sort()).toEqual(['review', 'test']);
    });

    it('should let project commands override user commands', async () => {
      // Both directories exist
      (fs.promises.access as jest.Mock).mockResolvedValue(undefined);

      // Both directories have review.md
      (fs.promises.readdir as jest.Mock).mockResolvedValue(['review.md']);

      const userContent = `---
{
  "name": "review",
  "description": "User review"
}
---
User review: $ARGUMENTS`;

      const projectContent = `---
{
  "name": "review",
  "description": "Project review"
}
---
Project review: $ARGUMENTS`;

      // Match based on the exact directory structure
      (fs.promises.readFile as jest.Mock).mockImplementation(
        async (filePath: string) => {
          // User directory: /home/user/.agent-core/commands/review.md
          if (filePath.includes('home/user')) return userContent;
          // Project directory: /project/.agent-core/commands/review.md
          if (filePath.includes('project')) return projectContent;
          throw new Error('ENOENT');
        },
      );

      const result = await discoverCommands('/project', '/home/user');

      expect(result).toHaveLength(1);
      expect(result[0].description).toBe('Project review');
    });

    it('should return empty array when no commands found', async () => {
      (fs.promises.access as jest.Mock).mockRejectedValue(new Error('ENOENT'));

      const result = await discoverCommands('/project', '/home/user');

      expect(result).toEqual([]);
    });

    it('should skip non-.md files', async () => {
      (fs.promises.access as jest.Mock).mockResolvedValue(undefined);
      (fs.promises.readdir as jest.Mock).mockResolvedValue([
        'command.md',
        'readme.txt',
        'config.json',
      ]);

      const cmdContent = `---
{
  "name": "command"
}
---
Prompt`;

      (fs.promises.readFile as jest.Mock).mockResolvedValue(cmdContent);

      const result = await discoverCommands('/project', '/home/user');

      expect(result).toHaveLength(1);
      expect(result[0].name).toBe('command');
    });
  });

  // -------------------------------------------------------------------------
  // getAvailablePlaceholders
  // -------------------------------------------------------------------------

  describe('getAvailablePlaceholders', () => {
    it('should return list of available placeholders', () => {
      const placeholders = getAvailablePlaceholders();

      expect(placeholders).toContain('ARGUMENTS');
      expect(placeholders).toContain('CWD');
      expect(placeholders).toContain('DATE');
      expect(placeholders).toContain('USER');
    });
  });
});
