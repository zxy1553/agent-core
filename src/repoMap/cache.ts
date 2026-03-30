/**
 * Repository Map -- Tag Cache (Feature 17)
 *
 * In-memory cache for FileParseResult objects, keyed by file path.
 * Uses content-hash validation: a cached entry is only returned if its
 * contentHash matches the caller-provided hash, preventing stale reads.
 */

import type { FileParseResult } from './types';
import { getLogger } from '../logger';

const logger = getLogger();

export class TagCache {
  private store: Map<string, FileParseResult> = new Map();

  /**
   * Get a cached parse result, but only if the content hash still matches.
   * Returns undefined on miss or stale entry.
   */
  get(filePath: string, contentHash: string): FileParseResult | undefined {
    const entry = this.store.get(filePath);
    if (!entry) {
      return undefined;
    }
    if (entry.contentHash !== contentHash) {
      logger.debug(`Cache stale for ${filePath}: expected ${contentHash}, got ${entry.contentHash}`);
      return undefined;
    }
    return entry;
  }

  /**
   * Store a parse result, keyed by its filePath.
   */
  set(filePath: string, result: FileParseResult): void {
    this.store.set(filePath, result);
  }

  /**
   * Bulk remove entries for files that no longer exist.
   */
  removeFiles(filePaths: string[]): void {
    for (const fp of filePaths) {
      this.store.delete(fp);
    }
    if (filePaths.length > 0) {
      logger.debug(`Cache: removed ${filePaths.length} entries`);
    }
  }

  /**
   * Clear the entire cache.
   */
  clear(): void {
    const prevSize = this.store.size;
    this.store.clear();
    logger.debug(`Cache cleared (${prevSize} entries)`);
  }

  /**
   * Number of cached entries.
   */
  size(): number {
    return this.store.size;
  }
}
