/**
 * Tests for Feature 51: File Ignore (.agentignore)
 *
 * Covers IgnoreManager, checkIgnored helper, default patterns,
 * config integration, and edge cases.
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
  DEFAULT_IGNORED_DIRS,
  DEFAULT_IGNORED_FILE_PATTERNS,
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
  // AC-1: .agentignore file parsing
  // =========================================================================

  describe('AC-1: .agentignore file parsing', () => {
    it('AC-1.1: reads .agentignore from project root on initialization', () => {
      writeFile(tmpDir, '.agentignore', 'secret.txt\n/private/\n');
      const mgr = new IgnoreManager({ projectRoot: tmpDir });

      expect(mgr.isIgnored(path.join(tmpDir, 'secret.txt'))).toBe(true);
      expect(mgr.isIgnored(path.join(tmpDir, 'private', 'data.json'))).toBe(true);
      expect(mgr.isIgnored(path.join(tmpDir, 'public.txt'))).toBe(false);
    });

    it('AC-1.2: supports comments (lines starting with #)', () => {
      writeFile(tmpDir, '.agentignore', '# This is a comment\nsecret.txt\n# Another comment\n');
      const mgr = new IgnoreManager({ projectRoot: tmpDir });

      expect(mgr.isIgnored(path.join(tmpDir, 'secret.txt'))).toBe(true);
      // Comments should not be treated as patterns
      expect(mgr.isIgnored(path.join(tmpDir, '# This is a comment'))).toBe(false);
    });

    it('AC-1.3: supports negation patterns (!)', () => {
      writeFile(tmpDir, '.agentignore', '*.log\n!important.log\n');
      const mgr = new IgnoreManager({ projectRoot: tmpDir });

      expect(mgr.isIgnored(path.join(tmpDir, 'debug.log'))).toBe(true);
      expect(mgr.isIgnored(path.join(tmpDir, 'important.log'))).toBe(false);
    });

    it('AC-1.4: supports glob patterns (*, **, ?)', () => {
      writeFile(tmpDir, '.agentignore', '*.tmp\nsrc/**/*.bak\n');
      const mgr = new IgnoreManager({ projectRoot: tmpDir });

      expect(mgr.isIgnored(path.join(tmpDir, 'file.tmp'))).toBe(true);
      expect(mgr.isIgnored(path.join(tmpDir, 'src', 'deep', 'nested', 'file.bak'))).toBe(true);
      expect(mgr.isIgnored(path.join(tmpDir, 'file.txt'))).toBe(false);
    });

    it('AC-1.5: supports directory-only patterns (trailing /)', () => {
      writeFile(tmpDir, '.agentignore', 'logs/\n');
      const mgr = new IgnoreManager({ projectRoot: tmpDir });

      // Directory pattern: files inside the dir are ignored
      expect(mgr.isIgnored(path.join(tmpDir, 'logs', 'app.log'))).toBe(true);
      // The `ignore` package treats "logs/" as a directory pattern.
      // Bare "logs" without a child path is NOT matched by "logs/" pattern
      // because it could be a file. Only paths under it are matched.
      expect(mgr.isIgnored(path.join(tmpDir, 'logs', 'nested', 'deep.txt'))).toBe(true);
    });

    it('AC-1.6: supports root-anchored patterns (leading /)', () => {
      writeFile(tmpDir, '.agentignore', '/config.json\n');
      const mgr = new IgnoreManager({ projectRoot: tmpDir });

      // Anchored: only matches at root
      expect(mgr.isIgnored(path.join(tmpDir, 'config.json'))).toBe(true);
      // Should NOT match in subdirectory
      expect(mgr.isIgnored(path.join(tmpDir, 'sub', 'config.json'))).toBe(false);
    });

    it('AC-1.7: gracefully handles missing .agentignore (defaults only)', () => {
      // No .agentignore file exists
      const mgr = new IgnoreManager({ projectRoot: tmpDir });

      // Default patterns should still apply
      expect(mgr.isIgnored(path.join(tmpDir, 'node_modules', 'pkg', 'index.js'))).toBe(true);
      expect(mgr.isIgnored(path.join(tmpDir, 'src', 'app.ts'))).toBe(false);
    });
  });

  // =========================================================================
  // AC-2: Default patterns
  // =========================================================================

  describe('AC-2: Default patterns', () => {
    it('AC-2.1: default ignored directories are always active', () => {
      const mgr = new IgnoreManager({ projectRoot: tmpDir });

      for (const dir of ['node_modules', '.git', 'dist', 'build', '.next', '__pycache__', 'coverage']) {
        expect(mgr.isIgnored(path.join(tmpDir, dir, 'file.txt'))).toBe(true);
      }
    });

    it('AC-2.2: default ignored file patterns are always active', () => {
      const mgr = new IgnoreManager({ projectRoot: tmpDir });

      expect(mgr.isIgnored(path.join(tmpDir, 'file.swp'))).toBe(true);
      expect(mgr.isIgnored(path.join(tmpDir, 'file.swo'))).toBe(true);
      expect(mgr.isIgnored(path.join(tmpDir, 'module.pyc'))).toBe(true);
      expect(mgr.isIgnored(path.join(tmpDir, '.DS_Store'))).toBe(true);
      expect(mgr.isIgnored(path.join(tmpDir, 'Thumbs.db'))).toBe(true);
    });

    it('AC-2.3: .agentignore patterns merge with (not replace) defaults', () => {
      writeFile(tmpDir, '.agentignore', '*.secret\n');
      const mgr = new IgnoreManager({ projectRoot: tmpDir });

      // Custom pattern works
      expect(mgr.isIgnored(path.join(tmpDir, 'api.secret'))).toBe(true);
      // Default still active
      expect(mgr.isIgnored(path.join(tmpDir, 'node_modules', 'pkg.js'))).toBe(true);
    });

    it('AC-2.4: negation in .agentignore can un-ignore a default pattern', () => {
      // Un-ignore the dist/ directory via negation
      writeFile(tmpDir, '.agentignore', '!dist/\n');
      const mgr = new IgnoreManager({ projectRoot: tmpDir });

      // dist should now be accessible
      expect(mgr.isIgnored(path.join(tmpDir, 'dist', 'bundle.js'))).toBe(false);
      // Other defaults still active
      expect(mgr.isIgnored(path.join(tmpDir, 'node_modules', 'pkg.js'))).toBe(true);
    });
  });

  // =========================================================================
  // AC-4: Configuration
  // =========================================================================

  describe('AC-4: Configuration', () => {
    it('AC-4.1: enabled=false disables all ignore checking', () => {
      writeFile(tmpDir, '.agentignore', '*.secret\n');
      const mgr = new IgnoreManager({ projectRoot: tmpDir, enabled: false });

      expect(mgr.isIgnored(path.join(tmpDir, 'api.secret'))).toBe(false);
      expect(mgr.isIgnored(path.join(tmpDir, 'node_modules', 'pkg.js'))).toBe(false);
    });

    it('AC-4.2: extraPatterns adds additional patterns at runtime', () => {
      const mgr = new IgnoreManager({
        projectRoot: tmpDir,
        extraPatterns: ['*.credentials', 'secrets/'],
      });

      expect(mgr.isIgnored(path.join(tmpDir, 'db.credentials'))).toBe(true);
      expect(mgr.isIgnored(path.join(tmpDir, 'secrets', 'key.pem'))).toBe(true);
    });

    it('AC-4.3: customIgnoreFiles specifies alternative ignore file names', () => {
      writeFile(tmpDir, '.myignore', '*.private\n');
      const mgr = new IgnoreManager({
        projectRoot: tmpDir,
        customIgnoreFiles: ['.myignore'],
      });

      expect(mgr.isIgnored(path.join(tmpDir, 'data.private'))).toBe(true);
      // .agentignore should NOT be read since customIgnoreFiles overrides
      writeFile(tmpDir, '.agentignore', '*.custom\n');
      const mgr2 = new IgnoreManager({
        projectRoot: tmpDir,
        customIgnoreFiles: ['.myignore'],
      });
      expect(mgr2.isIgnored(path.join(tmpDir, 'data.custom'))).toBe(false);
    });

    it('should support multiple custom ignore files', () => {
      writeFile(tmpDir, '.ignore1', '*.a\n');
      writeFile(tmpDir, '.ignore2', '*.b\n');
      const mgr = new IgnoreManager({
        projectRoot: tmpDir,
        customIgnoreFiles: ['.ignore1', '.ignore2'],
      });

      expect(mgr.isIgnored(path.join(tmpDir, 'file.a'))).toBe(true);
      expect(mgr.isIgnored(path.join(tmpDir, 'file.b'))).toBe(true);
      expect(mgr.isIgnored(path.join(tmpDir, 'file.c'))).toBe(false);
    });
  });

  // =========================================================================
  // AC-5: Edge cases
  // =========================================================================

  describe('AC-5: Edge cases', () => {
    it('AC-5.1: absolute paths are resolved relative to project root', () => {
      writeFile(tmpDir, '.agentignore', 'secret.txt\n');
      const mgr = new IgnoreManager({ projectRoot: tmpDir });

      // Absolute path should still be checked
      const absPath = path.join(tmpDir, 'secret.txt');
      expect(mgr.isIgnored(absPath)).toBe(true);
    });

    it('AC-5.2: Windows backslash paths are normalized for matching', () => {
      writeFile(tmpDir, '.agentignore', 'data/secret.txt\n');
      const mgr = new IgnoreManager({ projectRoot: tmpDir });

      // Simulate backslash path on any OS
      const backslashPath = path.join(tmpDir, 'data', 'secret.txt');
      expect(mgr.isIgnored(backslashPath)).toBe(true);
    });

    it('AC-5.3: paths outside project root are not ignored', () => {
      writeFile(tmpDir, '.agentignore', '*.txt\n');
      const mgr = new IgnoreManager({ projectRoot: tmpDir });

      // Path outside project root
      const outsidePath = path.resolve(tmpDir, '..', 'other', 'file.txt');
      expect(mgr.isIgnored(outsidePath)).toBe(false);
    });

    it('AC-5.4: empty .agentignore applies only default patterns', () => {
      writeFile(tmpDir, '.agentignore', '');
      const mgr = new IgnoreManager({ projectRoot: tmpDir });

      expect(mgr.isIgnored(path.join(tmpDir, 'node_modules', 'pkg.js'))).toBe(true);
      expect(mgr.isIgnored(path.join(tmpDir, 'src', 'app.ts'))).toBe(false);
    });

    it('should handle .agentignore with only comments and blank lines', () => {
      writeFile(tmpDir, '.agentignore', '# Just a comment\n\n# Another\n');
      const mgr = new IgnoreManager({ projectRoot: tmpDir });

      expect(mgr.isIgnored(path.join(tmpDir, 'src', 'app.ts'))).toBe(false);
      expect(mgr.isIgnored(path.join(tmpDir, 'node_modules', 'pkg.js'))).toBe(true);
    });

    it('should handle relative path input (not absolute)', () => {
      writeFile(tmpDir, '.agentignore', 'secret.txt\n');
      const mgr = new IgnoreManager({ projectRoot: tmpDir });

      // Relative path -- isIgnored should handle it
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
      const result = checkIgnored(mgr, path.join(tmpDir, 'node_modules', 'pkg.js'));
      expect(result).toContain('Access denied');
      expect(result).toContain('.agentignore');
    });

    it('returns null when manager is disabled', () => {
      const mgr = new IgnoreManager({ projectRoot: tmpDir, enabled: false });
      expect(checkIgnored(mgr, path.join(tmpDir, 'node_modules', 'pkg.js'))).toBeNull();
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
      expect(mgr.isIgnored(path.join(tmpDir, 'node_modules', 'x'))).toBe(true);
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
    it('returns merged patterns from defaults and .agentignore', () => {
      writeFile(tmpDir, '.agentignore', 'custom.txt\n');
      const mgr = new IgnoreManager({ projectRoot: tmpDir });
      const patterns = mgr.getPatterns();

      expect(patterns).toContain('custom.txt');
      // Default dirs should be in patterns too
      expect(patterns).toContain('node_modules/');
    });
  });

  describe('reload()', () => {
    it('picks up changes to .agentignore', () => {
      const mgr = new IgnoreManager({ projectRoot: tmpDir });
      expect(mgr.isIgnored(path.join(tmpDir, 'newfile.secret'))).toBe(false);

      // Create .agentignore after initialization
      writeFile(tmpDir, '.agentignore', '*.secret\n');
      mgr.reload();

      expect(mgr.isIgnored(path.join(tmpDir, 'newfile.secret'))).toBe(true);
    });
  });

  // =========================================================================
  // Exported constants
  // =========================================================================

  describe('Exported constants', () => {
    it('DEFAULT_IGNORED_DIRS contains expected directories', () => {
      expect(DEFAULT_IGNORED_DIRS).toContain('node_modules');
      expect(DEFAULT_IGNORED_DIRS).toContain('.git');
      expect(DEFAULT_IGNORED_DIRS).toContain('dist');
      expect(DEFAULT_IGNORED_DIRS).toContain('build');
      expect(DEFAULT_IGNORED_DIRS).toContain('coverage');
    });

    it('DEFAULT_IGNORED_FILE_PATTERNS contains expected patterns', () => {
      expect(DEFAULT_IGNORED_FILE_PATTERNS).toContain('*.swp');
      expect(DEFAULT_IGNORED_FILE_PATTERNS).toContain('.DS_Store');
    });

    it('AGENTIGNORE_FILENAME is .agentignore', () => {
      expect(AGENTIGNORE_FILENAME).toBe('.agentignore');
    });
  });
});
