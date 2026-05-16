/**
 * Daemon History -- Feature 70 (Agent Daemon Phase 1, Task 4)
 *
 * JSONL-based persistent storage for task run records.
 * Each task gets its own file: <dir>/<sanitized-name>.jsonl
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import type { TaskRunRecord } from './types';

// ============================================================================
// DaemonHistory
// ============================================================================

export class DaemonHistory {
  private readonly dir: string;

  constructor(dir: string) {
    this.dir = dir;
  }

  /**
   * Append a run record to the task's JSONL file.
   * Creates the history directory if it does not exist.
   */
  async append(record: TaskRunRecord): Promise<void> {
    await fs.promises.mkdir(this.dir, { recursive: true });
    const filePath = this.filePath(record.taskName);
    const line = JSON.stringify(record) + '\n';
    await fs.promises.appendFile(filePath, line, 'utf-8');
  }

  /**
   * Read the most recent N records for a task.
   * Returns an empty array if the file does not exist.
   */
  async readRecent(taskName: string, count: number): Promise<TaskRunRecord[]> {
    const filePath = this.filePath(taskName);

    let content: string;
    try {
      content = await fs.promises.readFile(filePath, 'utf-8');
    } catch {
      return [];
    }

    const lines = content.split('\n').filter((line) => line.trim().length > 0);
    const records: TaskRunRecord[] = [];

    for (const line of lines) {
      try {
        records.push(JSON.parse(line) as TaskRunRecord);
      } catch {
        // skip malformed lines
      }
    }

    return records.slice(-count);
  }

  /**
   * Build the file path for a task's history file.
   * Sanitizes the task name: non-alphanumeric characters become underscores.
   */
  private filePath(taskName: string): string {
    const safeName = taskName.replace(/[^a-zA-Z0-9]/g, '_');
    return path.join(this.dir, `${safeName}.jsonl`);
  }
}
