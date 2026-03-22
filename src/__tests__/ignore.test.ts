/**
 * Tests for Feature 51: File Ignore (simplified)
 *
 * Covers IgnoreManager with the simplified pattern sources:
 * 1. Hardcoded .git/ only
 * 2. .gitignore (always read)
 * 3. .agentignore (always read)
 *
 * Also covers checkIgnored helper, singleton management, and edge cases.
 */
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import {
  IgnoreManager,
  checkIgnored,
  getIgnoreManager,
  initIgnoreManager,
  resetIgnoreManager,
  AGENTIGNORE_FILENAME,
} from '../ignore';

// Helper: create temp directory for each test
function createTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ignore-test-'));
}

function cleanTempDir(dir: string): void {
  fs.rmSync(dir, { recursive: true, force: true });
}

function writeFile(dir: string, relativePath: string, content: string = ''): string {
  const fullPath = path.join(dir, relativePath);
  const parentDir = path.dirname(fullPath);
  fs.mkdirSync(parentDir, { recursive: true });
  fs.writeFileSync(fullPath, content, 'utf-8');
  return fullPath;
}

describe('IgnoreManager', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = createTempDir();
    resetIgnoreManager();
  });

  afterEach(() => {
    cleanTempDir(tmpDir);
    resetIgnoreManager();
  });

  // =========================================================================
  // Hardcoded patterns
  // =========================================================================

  describe('Hardcoded patterns', () => {
    it('always ignores .git/ directory', () => {
      const mgr = new IgnoreManager({ projectRoot: tmpDir });
      expect(mgr.isIgnored(path.join(tmpDir, '.git', 'config'))).toBe(true);
      expect(mgr.isIgnored(path.join(tmpDir, '.git', 'objects', 'abc'))).toBe(true);
    });

    it('does NOT hardcode node_modules, dist, or other directories', () => {
      // No .gitignore, no .agentignore -- only .git/ is ignored
      const mgr = new IgnoreManager({ projectRoot: tmpDir });
      expect(mgr.isIgnored(path.join(tmpDir, 'node_modules', 'pkg', 'index.js'))).toBe(false);
      expect(mgr.isIgnored(path.join(tmpDir, 'dist', 'bundle.js'))).toBe(false);
      expect(mgr.isIgnored(path.join(tmpDir, 'build', 'output.js'))).toBe(false);
      expect(mgr.isIgnored(path.join(tmpDir, '.DS_Store'))).toBe(false);
    });
  });

  // =========================================================================
  // .gitignore support
  // =========================================================================

  describe('.gitignore support', () => {
    it('reads .gitignore by default', () => {
      writeFile(tmpDir, '.gitignore', 'node_modules/\ndist/\n*.log\n');
      const mgr = new IgnoreManager({ projectRoot: tmpDir });

      expect(mgr.isIgnored(path.join(tmpDir, 'node_modules', 'pkg.js'))).toBe(true);
      expect(mgr.isIgnored(path.join(tmpDir, 'dist', 'bundle.js'))).toBe(true);
      expect(mgr.isIgnored(path.join(tmpDir, 'debug.log'))).toBe(true);
      expect(mgr.isIgnored(path.join(tmpDir, 'src', 'app.ts'))).toBe(false);
    });

    it('gracefully handles missing .gitignore', () => {
      // No .gitignore exists
      const mgr = new IgnoreManager({ projectRoot: tmpDir });
      // Only .git/ should be ignored
      expect(mgr.isIgnored(path.join(tmpDir, '.git', 'HEAD'))).toBe(true);
      expect(mgr.isIgnored(path.join(tmpDir, 'src', 'app.ts'))).toBe(false);
    });
  });

  // =========================================================================
  // .agentignore file parsing
  // =========================================================================

  describe('.agentignore file parsing', () => {
    it('reads .agentignore from project root on initialization', () => {
      writeFile(tmpDir, '.agentignore', 'secret.txt\n/private/\n');
      const mgr = new IgnoreManager({ projectRoot: tmpDir });

      expect(mgr.isIgnored(path.join(tmpDir, 'secret.txt'))).toBe(true);
      expect(mgr.isIgnored(path.join(tmpDir, 'private', 'data.json'))).toBe(true);
      expect(mgr.isIgnored(path.join(tmpDir, 'public.txt'))).toBe(false);
    });

    it('supports comments (lines starting with #)', () => {
      writeFile(tmpDir, '.agentignore', '# This is a comment\nsecret.txt\n# Another comment\n');
      const mgr = new IgnoreManager({ projectRoot: tmpDir });

      expect(mgr.isIgnored(path.join(tmpDir, 'secret.txt'))).toBe(true);
      expect(mgr.isIgnored(path.join(tmpDir, '# This is a comment'))).toBe(false);
    });

    it('supports negation patterns (!)', () => {
      writeFile(tmpDir, '.agentignore', '*.log\n!important.log\n');
      const mgr = new IgnoreManager({ projectRoot: tmpDir });

      expect(mgr.isIgnored(path.join(tmpDir, 'debug.log'))).toBe(true);
      expect(mgr.isIgnored(path.join(tmpDir, 'important.log'))).toBe(false);
    });

    it('supports glob patterns (*, **, ?)', () => {
      writeFile(tmpDir, '.agentignore', '*.tmp\nsrc/**/*.bak\n');
      const mgr = new IgnoreManager({ projectRoot: tmpDir });

      expect(mgr.isIgnored(path.join(tmpDir, 'file.tmp'))).toBe(true);
      expect(mgr.isIgnored(path.join(tmpDir, 'src', 'deep', 'nested', 'file.bak'))).toBe(true);
      expect(mgr.isIgnored(path.join(tmpDir, 'file.txt'))).toBe(false);
    });

    it('supports directory-only patterns (trailing /)', () => {
      writeFile(tmpDir, '.agentignore', 'logs/\n');
      const mgr = new IgnoreManager({ projectRoot: tmpDir });

      expect(mgr.isIgnored(path.join(tmpDir, 'logs', 'app.log'))).toBe(true);
      expect(mgr.isIgnored(path.join(tmpDir, 'logs', 'nested', 'deep.txt'))).toBe(true);
    });

    it('supports root-anchored patterns (leading /)', () => {
      writeFile(tmpDir, '.agentignore', '/config.json\n');
      const mgr = new IgnoreManager({ projectRoot: tmpDir });

      expect(mgr.isIgnored(path.join(tmpDir, 'config.json'))).toBe(true);
      expect(mgr.isIgnored(path.join(tmpDir, 'sub', 'config.json'))).toBe(false);
    });

    it('gracefully handles missing .agentignore', () => {
      const mgr = new IgnoreManager({ projectRoot: tmpDir });
      // Only .git/ should be ignored
      expect(mgr.isIgnored(path.join(tmpDir, '.git', 'HEAD'))).toBe(true);
      expect(mgr.isIgnored(path.join(tmpDir, 'src', 'app.ts'))).toBe(false);
    });
  });

  // =========================================================================
  // Merged behavior (.gitignore + .agentignore)
  // =========================================================================

  describe('Merged patterns', () => {
    it('.agentignore patterns merge with .gitignore patterns', () => {
      writeFile(tmpDir, '.gitignore', 'node_modules/\n');
      writeFile(tmpDir, '.agentignore', '*.secret\n');
      const mgr = new IgnoreManager({ projectRoot: tmpDir });

      expect(mgr.isIgnored(path.join(tmpDir, 'node_modules', 'pkg.js'))).toBe(true);
      expect(mgr.isIgnored(path.join(tmpDir, 'api.secret'))).toBe(true);
      expect(mgr.isIgnored(path.join(tmpDir, 'src', 'app.ts'))).toBe(false);
    });

    it('.agentignore negation can un-ignore a .gitignore pattern', () => {
      writeFile(tmpDir, '.gitignore', 'dist/\n');
      writeFile(tmpDir, '.agentignore', '!dist/\n');
      const mgr = new IgnoreManager({ projectRoot: tmpDir });

      // dist should now be accessible because .agentignore un-ignores it
      expect(mgr.isIgnored(path.join(tmpDir, 'dist', 'bundle.js'))).toBe(false);
    });
  });

  // =========================================================================
  // Edge cases
  // =========================================================================

  describe('Edge cases', () => {
    it('absolute paths are resolved relative to project root', () => {
      writeFile(tmpDir, '.agentignore', 'secret.txt\n');
      const mgr = new IgnoreManager({ projectRoot: tmpDir });

      const absPath = path.join(tmpDir, 'secret.txt');
      expect(mgr.isIgnored(absPath)).toBe(true);
    });

    it('Windows backslash paths are normalized for matching', () => {
      writeFile(tmpDir, '.agentignore', 'data/secret.txt\n');
      const mgr = new IgnoreManager({ projectRoot: tmpDir });

      const backslashPath = path.join(tmpDir, 'data', 'secret.txt');
      expect(mgr.isIgnored(backslashPath)).toBe(true);
    });

    it('paths outside project root are not ignored', () => {
      writeFile(tmpDir, '.agentignore', '*.txt\n');
      const mgr = new IgnoreManager({ projectRoot: tmpDir });

      const outsidePath = path.resolve(tmpDir, '..', 'other', 'file.txt');
      expect(mgr.isIgnored(outsidePath)).toBe(false);
    });

    it('empty .agentignore applies only .git/ and .gitignore patterns', () => {
      writeFile(tmpDir, '.agentignore', '');
      writeFile(tmpDir, '.gitignore', 'node_modules/\n');
      const mgr = new IgnoreManager({ projectRoot: tmpDir });

      expect(mgr.isIgnored(path.join(tmpDir, 'node_modules', 'pkg.js'))).toBe(true);
      expect(mgr.isIgnored(path.join(tmpDir, '.git', 'HEAD'))).toBe(true);
      expect(mgr.isIgnored(path.join(tmpDir, 'src', 'app.ts'))).toBe(false);
    });

    it('handles .agentignore with only comments and blank lines', () => {
      writeFile(tmpDir, '.agentignore', '# Just a comment\n\n# Another\n');
      const mgr = new IgnoreManager({ projectRoot: tmpDir });

      expect(mgr.isIgnored(path.join(tmpDir, 'src', 'app.ts'))).toBe(false);
      expect(mgr.isIgnored(path.join(tmpDir, '.git', 'HEAD'))).toBe(true);
    });

    it('handles relative path input (not absolute)', () => {
      writeFile(tmpDir, '.agentignore', 'secret.txt\n');
      const mgr = new IgnoreManager({ projectRoot: tmpDir });

      expect(mgr.isIgnored('secret.txt')).toBe(true);
      expect(mgr.isIgnored('allowed.txt')).toBe(false);
    });
  });

  // =========================================================================
  // checkIgnored helper
  // =========================================================================

  describe('checkIgnored()', () => {
    it('returns null for allowed paths', () => {
      const mgr = new IgnoreManager({ projectRoot: tmpDir });
      expect(checkIgnored(mgr, path.join(tmpDir, 'src', 'app.ts'))).toBeNull();
    });

    it('returns error string for ignored paths', () => {
      const mgr = new IgnoreManager({ projectRoot: tmpDir });
      const result = checkIgnored(mgr, path.join(tmpDir, '.git', 'config'));
      expect(result).toContain('Access denied');
      expect(result).toContain('ignore rules');
    });
  });

  // =========================================================================
  // Singleton management
  // =========================================================================

  describe('Singleton management', () => {
    it('initIgnoreManager creates a global instance', () => {
      initIgnoreManager({ projectRoot: tmpDir });
      const mgr = getIgnoreManager();
      expect(mgr).toBeDefined();
      expect(mgr.isIgnored(path.join(tmpDir, '.git', 'HEAD'))).toBe(true);
    });

    it('getIgnoreManager throws if not initialized', () => {
      resetIgnoreManager();
      expect(() => getIgnoreManager()).toThrow('IgnoreManager not initialized');
    });

    it('resetIgnoreManager clears the singleton', () => {
      initIgnoreManager({ projectRoot: tmpDir });
      expect(getIgnoreManager()).toBeDefined();
      resetIgnoreManager();
      expect(() => getIgnoreManager()).toThrow();
    });
  });

  // =========================================================================
  // getPatterns() and reload()
  // =========================================================================

  describe('getPatterns()', () => {
    it('returns merged patterns from .git/ hardcode + .gitignore + .agentignore', () => {
      writeFile(tmpDir, '.gitignore', 'node_modules/\n');
      writeFile(tmpDir, '.agentignore', 'custom.txt\n');
      const mgr = new IgnoreManager({ projectRoot: tmpDir });
      const patterns = mgr.getPatterns();

      expect(patterns).toContain('.git/');
      expect(patterns).toContain('node_modules/');
      expect(patterns).toContain('custom.txt');
    });
  });

  describe('reload()', () => {
    it('picks up changes to .agentignore', () => {
      const mgr = new IgnoreManager({ projectRoot: tmpDir });
      expect(mgr.isIgnored(path.join(tmpDir, 'newfile.secret'))).toBe(false);

      writeFile(tmpDir, '.agentignore', '*.secret\n');
      mgr.reload();

      expect(mgr.isIgnored(path.join(tmpDir, 'newfile.secret'))).toBe(true);
    });
  });

  // =========================================================================
  // Exported constants
  // =========================================================================

  describe('Exported constants', () => {
    it('AGENTIGNORE_FILENAME is .agentignore', () => {
      expect(AGENTIGNORE_FILENAME).toBe('.agentignore');
    });
  });
});
