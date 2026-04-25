/**
 * CLI run command registration tests
 */
import { CommandRegistry } from '../cli/registry';
import { registerRunCommands } from '../cli/commands/run';

describe('run command registration', () => {
  let registry: CommandRegistry;

  beforeEach(() => {
    registry = new CommandRegistry();
    registerRunCommands(registry);
  });

  it('registers the run command', () => {
    const cmd = registry.find('run', '');
    expect(cmd).toBeDefined();
    expect(cmd!.group).toBe('run');
    expect(cmd!.action).toBe('');
  });

  it('has the expected description', () => {
    const cmd = registry.find('run', '');
    expect(cmd!.description).toContain('non-interactive');
  });

  it('requires full bootstrap', () => {
    const cmd = registry.find('run', '');
    expect(cmd!.requires).toBe('full');
  });

  it('has expected options', () => {
    const cmd = registry.find('run', '');
    const optionNames = cmd!.options?.map(o => o.name) ?? [];
    expect(optionNames).toContain('prompt');
    expect(optionNames).toContain('output-format');
    expect(optionNames).toContain('input-format');
    expect(optionNames).toContain('model');
    expect(optionNames).toContain('max-turns');
    expect(optionNames).toContain('permission-mode');
    expect(optionNames).toContain('resume');
  });

  it('appears in registry list', () => {
    const groups = registry.groups();
    expect(groups).toContain('run');
  });
});
