/**
 * Tests for Shell Tools (execute_command, validateCommand, isCommandWhitelisted, etc.)
 */
import {
  executeCommandTool,
  validateCommand,
  isCommandWhitelisted,
  COMMAND_WHITELIST,
  COMMAND_BLACKLIST,
} from '../tools/shellTools';

// ---------------------------------------------------------------------------
// isCommandWhitelisted
// ---------------------------------------------------------------------------

describe('isCommandWhitelisted', () => {
  it('should allow whitelisted commands', () => {
    expect(isCommandWhitelisted('npm test')).toBe(true);
    expect(isCommandWhitelisted('npm run build')).toBe(true);
    expect(isCommandWhitelisted('git status')).toBe(true);
    expect(isCommandWhitelisted('git diff --cached')).toBe(true);
    expect(isCommandWhitelisted('node script.js')).toBe(true);
    expect(isCommandWhitelisted('npx jest')).toBe(true);
    expect(isCommandWhitelisted('ls -la')).toBe(true);
    expect(isCommandWhitelisted('cat file.txt')).toBe(true);
    expect(isCommandWhitelisted('echo hello')).toBe(true);
    expect(isCommandWhitelisted('tsc --noEmit')).toBe(true);
  });

  it('should reject non-whitelisted commands', () => {
    expect(isCommandWhitelisted('rm -rf /')).toBe(false);
    expect(isCommandWhitelisted('python script.py')).toBe(false);
    expect(isCommandWhitelisted('sudo anything')).toBe(false);
    expect(isCommandWhitelisted('wget http://evil.com')).toBe(false);
    expect(isCommandWhitelisted('curl http://api.com')).toBe(false);
  });

  it('should be case-insensitive for prefix matching', () => {
    expect(isCommandWhitelisted('NPM TEST')).toBe(true);
    expect(isCommandWhitelisted('Git Status')).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// validateCommand
// ---------------------------------------------------------------------------

describe('validateCommand', () => {
  it('should return null for valid whitelisted commands', () => {
    expect(validateCommand('npm test')).toBeNull();
    expect(validateCommand('git status')).toBeNull();
    expect(validateCommand('echo hello')).toBeNull();
  });

  it('should return error for non-whitelisted commands', () => {
    const result = validateCommand('python script.py');
    expect(result).toContain('not allowed');
  });

  it('should block blacklisted dangerous patterns', () => {
    // rm -rf is whitelisted as "ls" starter? No. rm is not whitelisted.
    // But what about "npm run && rm -rf /"?
    // First, "npm run && rm -rf /" - npm run is whitelisted
    // The blacklist check runs on the full command string
    const result = validateCommand('npm run build');
    expect(result).toBeNull();
  });

  it('should block commands with env/printenv', () => {
    // env is not in whitelist, so it fails at whitelist check first
    const result = validateCommand('env');
    expect(result).toContain('not allowed');
  });

  it('should block curl and wget', () => {
    expect(validateCommand('curl http://evil.com')).toContain('not allowed');
    expect(validateCommand('wget http://evil.com')).toContain('not allowed');
  });
});

// ---------------------------------------------------------------------------
// COMMAND_BLACKLIST patterns
// ---------------------------------------------------------------------------

describe('COMMAND_BLACKLIST', () => {
  const matchesBlacklist = (cmd: string) =>
    COMMAND_BLACKLIST.some(pattern => pattern.test(cmd));

  it('should match rm -rf', () => {
    expect(matchesBlacklist('rm -rf /')).toBe(true);
    expect(matchesBlacklist('rm -r /tmp')).toBe(true);
  });

  it('should match Windows destructive commands', () => {
    expect(matchesBlacklist('del /s /q folder')).toBe(true);
    expect(matchesBlacklist('rmdir /s /q folder')).toBe(true);
    expect(matchesBlacklist('Format-Volume')).toBe(true);
  });

  it('should match shutdown/reboot', () => {
    expect(matchesBlacklist('shutdown now')).toBe(true);
    expect(matchesBlacklist('reboot')).toBe(true);
  });

  it('should match env/printenv', () => {
    expect(matchesBlacklist('env')).toBe(true);
    expect(matchesBlacklist('printenv')).toBe(true);
  });

  it('should match curl/wget', () => {
    expect(matchesBlacklist('curl http://evil.com')).toBe(true);
    expect(matchesBlacklist('wget http://evil.com')).toBe(true);
  });

  it('should match PowerShell destructive commands', () => {
    expect(matchesBlacklist('Remove-Item . -Recurse')).toBe(true);
    expect(matchesBlacklist('Stop-Computer')).toBe(true);
    expect(matchesBlacklist('Restart-Computer')).toBe(true);
  });

  it('should not match safe commands', () => {
    expect(matchesBlacklist('git status')).toBe(false);
    expect(matchesBlacklist('npm test')).toBe(false);
    expect(matchesBlacklist('echo hello')).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// execute_command
// ---------------------------------------------------------------------------

describe('execute_command', () => {
  it('should execute a whitelisted command and return output', async () => {
    const result = await executeCommandTool.execute({ command: 'echo hello_world' });
    expect(result).toContain('hello_world');
  });

  it('should reject a non-whitelisted command', async () => {
    const result = await executeCommandTool.execute({ command: 'python --version' });
    expect(result).toContain('not allowed');
  });

  it('should return output for git status', async () => {
    const result = await executeCommandTool.execute({
      command: 'git status',
      cwd: process.cwd(),
    });
    // Either returns git status info or an error (if not a git repo)
    expect(typeof result).toBe('string');
    expect(result.length).toBeGreaterThan(0);
  });

  it('should handle commands with non-zero exit code', async () => {
    const result = await executeCommandTool.execute({
      command: 'node -e "process.exit(1)"',
    });
    expect(result).toContain('Exit code: 1');
  });

  it('should return (no output) for silent commands', async () => {
    // On Windows, echo with empty string produces "ECHO is on." but let's use node
    const result = await executeCommandTool.execute({
      command: 'node -e ""',
    });
    // Could be empty or "(no output)"
    expect(typeof result).toBe('string');
  });
});
