import {
  cleanApiResponse,
  cleanResponseDelta,
  safeJsonParse,
  formatError,
  isPlainObject,
  deepClone,
} from '../utils';

describe('utils', () => {
  describe('cleanApiResponse', () => {
    it('should return null for null input', () => {
      expect(cleanApiResponse(null)).toBeNull();
    });

    it('should return undefined for undefined input', () => {
      expect(cleanApiResponse(undefined)).toBeUndefined();
    });

    it('should clean null values from objects', () => {
      const input = { a: 1, b: null, c: 'test', d: null };
      const result = cleanApiResponse(input);
      expect(result).toEqual({ a: 1, c: 'test' });
    });

    it('should clean null values from nested objects', () => {
      const input = {
        level1: {
          level2: {
            value: 'test',
            nullValue: null,
          },
          other: null,
        },
        top: 'ok',
      };
      const result = cleanApiResponse(input);
      expect(result).toEqual({
        level1: {
          level2: {
            value: 'test',
          },
        },
        top: 'ok',
      });
    });

    it('should filter null from arrays', () => {
      const input = [1, null, 2, null, 3];
      const result = cleanApiResponse(input);
      expect(result).toEqual([1, 2, 3]);
    });

    it('should clean nested arrays', () => {
      const input = {
        items: [{ a: 1, b: null }, { c: null, d: 2 }, null],
      };
      const result = cleanApiResponse(input);
      expect(result).toEqual({
        items: [{ a: 1 }, { d: 2 }],
      });
    });
  });

  describe('cleanResponseDelta', () => {
    it('should remove null values from delta', () => {
      const delta = { content: 'hello', role: null, type: null };
      const result = cleanResponseDelta(delta);
      expect(result).toEqual({ content: 'hello' });
    });

    it('should return empty object for all null values', () => {
      const delta = { a: null, b: null };
      const result = cleanResponseDelta(delta);
      expect(result).toEqual({});
    });
  });

  describe('safeJsonParse', () => {
    it('should parse valid JSON', () => {
      const result = safeJsonParse<{ a: number }>('{"a": 1}');
      expect(result).toEqual({ a: 1 });
    });

    it('should return fallback for invalid JSON', () => {
      const fallback = { default: true };
      const result = safeJsonParse('invalid json', fallback);
      expect(result).toEqual(fallback);
    });

    it('should return null for invalid JSON without fallback', () => {
      const result = safeJsonParse('invalid json');
      expect(result).toBeNull();
    });
  });

  describe('formatError', () => {
    it('should format Error instances', () => {
      const error = new Error('Test error');
      expect(formatError(error)).toBe('Test error');
    });

    it('should stringify non-Error values', () => {
      expect(formatError('string error')).toBe('string error');
      expect(formatError(123)).toBe('123');
    });
  });

  describe('isPlainObject', () => {
    it('should return true for plain objects', () => {
      expect(isPlainObject({})).toBe(true);
      expect(isPlainObject({ a: 1 })).toBe(true);
    });

    it('should return false for arrays', () => {
      expect(isPlainObject([])).toBe(false);
      expect(isPlainObject([1, 2, 3])).toBe(false);
    });

    it('should return false for null', () => {
      expect(isPlainObject(null)).toBe(false);
    });

    it('should return false for primitives', () => {
      expect(isPlainObject(123)).toBe(false);
      expect(isPlainObject('string')).toBe(false);
    });
  });

  describe('deepClone', () => {
    it('should clone primitive values', () => {
      expect(deepClone(123)).toBe(123);
      expect(deepClone('string')).toBe('string');
      expect(deepClone(null)).toBe(null);
    });

    it('should clone arrays', () => {
      const arr = [1, [2, 3], { a: 4 }];
      const cloned = deepClone(arr);
      expect(cloned).toEqual(arr);
      expect(cloned).not.toBe(arr);
      expect(cloned[1]).not.toBe(arr[1]);
    });

    it('should clone objects', () => {
      const obj = { a: 1, b: { c: 2 } };
      const cloned = deepClone(obj);
      expect(cloned).toEqual(obj);
      expect(cloned).not.toBe(obj);
      expect(cloned.b).not.toBe(obj.b);
    });
  });
});
