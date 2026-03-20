/**
 * Tests for Truncation utilities
 */
import {
  truncateOutput,
  truncateHead,
  truncateTail,
  wouldTruncate,
  DEFAULT_MAX_LINES,
  DEFAULT_MAX_BYTES,
  MAX_LINE_WIDTH,
} from '../tools/truncation';

// Helper: generate N lines of text
function makeLines(n: number, lineContent = 'line'): string {
  return Array.from({ length: n }, (_, i) => `${lineContent} ${i + 1}`).join('\n');
}

// ---------------------------------------------------------------------------
// truncateOutput - basic
// ---------------------------------------------------------------------------

describe('truncateOutput', () => {
  it('should return unchanged content when within limits', () => {
    const text = 'short text';
    const result = truncateOutput(text);
    expect(result.truncated).toBe(false);
    expect(result.content).toBe(text);
  });

  it('should truncate when line count exceeds maxLines', () => {
    const text = makeLines(100);
    const result = truncateOutput(text, { maxLines: 10 });
    expect(result.truncated).toBe(true);
    if (result.truncated) {
      expect(result.originalLines).toBe(100);
      expect(result.removedLines).toBe(90);
      expect(result.content).toContain('OUTPUT TRUNCATED');
    }
  });

  it('should truncate when byte size exceeds maxBytes', () => {
    // Create a text that is small in lines but large in bytes
    const bigLine = 'x'.repeat(1000);
    const text = `${bigLine}\n${bigLine}\n${bigLine}`;
    const result = truncateOutput(text, { maxBytes: 500 });
    expect(result.truncated).toBe(true);
    if (result.truncated) {
      expect(result.content).toContain('OUTPUT TRUNCATED');
    }
  });

  it('should default to head direction (keep beginning)', () => {
    const text = makeLines(20);
    const result = truncateOutput(text, { maxLines: 5 });
    expect(result.truncated).toBe(true);
    expect(result.content).toContain('line 1');
    expect(result.content).toContain('line 5');
    expect(result.content).not.toContain('line 20');
  });

  it('should support tail direction (keep end)', () => {
    const text = makeLines(20);
    const result = truncateOutput(text, { maxLines: 5, direction: 'tail' });
    expect(result.truncated).toBe(true);
    expect(result.content).toContain('line 20');
    // 'line 16' contains 'line 1' as substring, so use regex for exact match
    expect(result.content).not.toMatch(/\bline 1\b[^0-9]/);
  });

  it('should trim long lines when trimLongLines is true (default)', () => {
    const longLine = 'a'.repeat(MAX_LINE_WIDTH + 500);
    const text = longLine + '\nshort line';
    // Force truncation by exceeding line limit
    const result = truncateOutput(text, { maxLines: 1 });
    expect(result.truncated).toBe(true);
    expect(result.content).toContain('[LINE TRUNCATED]');
  });

  it('should not trim long lines when trimLongLines is false', () => {
    const longLine = 'a'.repeat(MAX_LINE_WIDTH + 500);
    const text = longLine + '\nshort';
    const result = truncateOutput(text, { maxLines: 1, trimLongLines: false });
    expect(result.truncated).toBe(true);
    expect(result.content).not.toContain('[LINE TRUNCATED]');
  });

  it('should include notice with original stats', () => {
    const text = makeLines(50);
    const result = truncateOutput(text, { maxLines: 10 });
    expect(result.truncated).toBe(true);
    expect(result.content).toContain('Original: 50 lines');
  });
});

// ---------------------------------------------------------------------------
// truncateHead / truncateTail convenience wrappers
// ---------------------------------------------------------------------------

describe('truncateHead', () => {
  it('should keep the beginning of text', () => {
    const text = makeLines(20);
    const result = truncateHead(text, 5);
    expect(result.truncated).toBe(true);
    expect(result.content).toContain('line 1');
    expect(result.content).not.toContain('line 20');
  });

  it('should not truncate when within limits', () => {
    const text = 'small';
    const result = truncateHead(text);
    expect(result.truncated).toBe(false);
  });
});

describe('truncateTail', () => {
  it('should keep the end of text', () => {
    const text = makeLines(20);
    const result = truncateTail(text, 5);
    expect(result.truncated).toBe(true);
    expect(result.content).toContain('line 20');
    expect(result.content).not.toMatch(/^line 1$/m);
  });

  it('should not truncate when within limits', () => {
    const text = 'small';
    const result = truncateTail(text);
    expect(result.truncated).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// wouldTruncate
// ---------------------------------------------------------------------------

describe('wouldTruncate', () => {
  it('should return false for small text', () => {
    expect(wouldTruncate('hello')).toBe(false);
  });

  it('should return true when lines exceed limit', () => {
    const text = makeLines(DEFAULT_MAX_LINES + 1);
    expect(wouldTruncate(text)).toBe(true);
  });

  it('should return true when bytes exceed limit', () => {
    const text = 'x'.repeat(DEFAULT_MAX_BYTES + 1);
    expect(wouldTruncate(text)).toBe(true);
  });

  it('should respect custom limits', () => {
    const text = makeLines(10);
    expect(wouldTruncate(text, 5)).toBe(true);
    expect(wouldTruncate(text, 100)).toBe(false);
  });
});
