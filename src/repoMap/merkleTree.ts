/**
 * Repository Map -- Merkle Tree (Feature 17)
 *
 * Build a Merkle tree from the filesystem for incremental change detection.
 * Leaf nodes = files (hash of content), directory nodes = hash of sorted children.
 * diff() compares two trees and returns added/changed/removed/unchanged file lists.
 */

import * as crypto from 'crypto';
import * as fs from 'fs/promises';
import * as path from 'path';
import type { MerkleNode, MerkleTree, MerkleDiff } from './types';
import { getLogger } from '../logger';
import { getIgnoreManagerSafe } from '../ignore';

const logger = getLogger();

/**
 * SHA-256 hash of a string, returned as hex.
 */
export function hashContent(content: string): string {
  return crypto.createHash('sha256').update(content, 'utf8').digest('hex');
}

/**
 * Read a file and return its SHA-256 hex hash.
 */
export async function hashFile(filePath: string): Promise<string> {
  const content = await fs.readFile(filePath, 'utf8');
  return hashContent(content);
}

/**
 * Compute a deterministic hash for a directory node from its children.
 * Children are sorted alphabetically by name, then concatenated as "name:hash\n".
 */
export function hashDirectory(children: Map<string, string>): string {
  const sortedEntries = Array.from(children.entries()).sort((a, b) =>
    a[0].localeCompare(b[0]),
  );
  const combined = sortedEntries.map(([name, hash]) => `${name}:${hash}\n`).join('');
  return hashContent(combined);
}

/**
 * Recursively build a MerkleTree from the filesystem.
 *
 * @param rootDir - Absolute path to the project root
 * @param fileFilter - Predicate receiving a relative path; return true to include
 * @param maxFiles - Stop scanning after this many files (default: unlimited)
 * @returns Complete MerkleTree with root node, fileHashes map, and fileCount
 */
export async function build(
  rootDir: string,
  fileFilter: (relativePath: string) => boolean,
  maxFiles?: number,
): Promise<MerkleTree> {
  const fileHashes = new Map<string, string>();
  let fileCount = 0;
  const ignoreManager = getIgnoreManagerSafe();

  async function walkDir(dirPath: string): Promise<MerkleNode | null> {
    let entries;
    try {
      entries = await fs.readdir(dirPath, { withFileTypes: true });
    } catch (err) {
      logger.warn(`Failed to read directory: ${dirPath}`, { error: err });
      return null;
    }

    // Sort entries for deterministic ordering
    entries.sort((a, b) => a.name.localeCompare(b.name));

    const children = new Map<string, MerkleNode>();
    const childHashes = new Map<string, string>();

    for (const entry of entries) {
      // Check maxFiles limit
      if (maxFiles !== undefined && fileCount >= maxFiles) {
        break;
      }

      const fullPath = path.join(dirPath, entry.name);
      const relativePath = path.relative(rootDir, fullPath).replace(/\\/g, '/');

      // Check ignore patterns
      if (ignoreManager && ignoreManager.isIgnored(relativePath)) {
        continue;
      }

      if (entry.isDirectory()) {
        // Skip hidden directories
        if (entry.name.startsWith('.')) {
          continue;
        }

        const childNode = await walkDir(fullPath);
        if (childNode) {
          children.set(entry.name, childNode);
          childHashes.set(entry.name, childNode.hash);
        }
      } else if (entry.isFile()) {
        if (!fileFilter(relativePath)) {
          continue;
        }

        try {
          const contentHash = await hashFile(fullPath);
          const leafNode: MerkleNode = {
            path: relativePath,
            hash: contentHash,
            type: 'file',
          };
          children.set(entry.name, leafNode);
          childHashes.set(entry.name, contentHash);
          fileHashes.set(relativePath, contentHash);
          fileCount++;
        } catch (err) {
          logger.warn(`Failed to hash file: ${fullPath}`, { error: err });
        }
      }
    }

    // Empty directory (no children survived filtering) => skip
    if (children.size === 0) {
      return null;
    }

    const dirRelativePath = path.relative(rootDir, dirPath).replace(/\\/g, '/');
    const dirHash = hashDirectory(childHashes);

    return {
      path: dirRelativePath || '.',
      hash: dirHash,
      type: 'directory',
      children,
    };
  }

  logger.debug(`Building Merkle tree for: ${rootDir}`);
  const rootNode = await walkDir(rootDir);

  const tree: MerkleTree = {
    root: rootNode ?? {
      path: '.',
      hash: hashContent(''),
      type: 'directory',
      children: new Map(),
    },
    fileHashes,
    fileCount,
  };

  logger.debug(`Merkle tree built: ${fileCount} files`);
  return tree;
}

/**
 * Compare two Merkle trees and compute the diff.
 *
 * If oldTree is null, all files in newTree are reported as "added".
 * Unchanged subtrees (same directory hash) are skipped entirely for efficiency.
 */
export function diff(oldTree: MerkleTree | null, newTree: MerkleTree): MerkleDiff {
  const changed: string[] = [];
  const added: string[] = [];
  const removed: string[] = [];
  const unchanged: string[] = [];

  if (oldTree === null) {
    // Everything is new
    for (const filePath of newTree.fileHashes.keys()) {
      added.push(filePath);
    }
    return { changed, added, removed, unchanged };
  }

  // Walk both trees in parallel
  function walkDiff(
    oldNode: MerkleNode | undefined,
    newNode: MerkleNode | undefined,
  ): void {
    // Both undefined -- nothing to do
    if (!oldNode && !newNode) return;

    // Only in new tree
    if (!oldNode && newNode) {
      collectFiles(newNode, added);
      return;
    }

    // Only in old tree
    if (oldNode && !newNode) {
      collectFiles(oldNode, removed);
      return;
    }

    // Both exist -- TypeScript narrowing
    const old = oldNode!;
    const cur = newNode!;

    // Same hash => entire subtree unchanged
    if (old.hash === cur.hash) {
      collectFiles(cur, unchanged);
      return;
    }

    // Both are files (leaf nodes) with different hashes => changed
    if (old.type === 'file' && cur.type === 'file') {
      changed.push(cur.path);
      return;
    }

    // Both are directories -- recurse into children
    if (old.type === 'directory' && cur.type === 'directory') {
      const oldChildren = old.children ?? new Map<string, MerkleNode>();
      const newChildren = cur.children ?? new Map<string, MerkleNode>();

      const allKeys = new Set([...oldChildren.keys(), ...newChildren.keys()]);
      for (const key of allKeys) {
        walkDiff(oldChildren.get(key), newChildren.get(key));
      }
      return;
    }

    // Type mismatch (file <-> directory): treat as remove old + add new
    if (old.type !== cur.type) {
      collectFiles(old, removed);
      collectFiles(cur, added);
    }
  }

  /**
   * Collect all leaf file paths from a node into the target array.
   */
  function collectFiles(node: MerkleNode, target: string[]): void {
    if (node.type === 'file') {
      target.push(node.path);
      return;
    }
    if (node.children) {
      for (const child of node.children.values()) {
        collectFiles(child, target);
      }
    }
  }

  walkDiff(oldTree.root, newTree.root);
  return { changed, added, removed, unchanged };
}
