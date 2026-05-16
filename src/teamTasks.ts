/**
 * Team Shared Tasks
 *
 * @deprecated Part of the deprecated team system (Feature 82).
 * Sub-agents (Feature 18) should be used directly instead.
 */

import * as fs from 'fs';
import * as path from 'path';
import { withLockedFile } from './teamMailbox';

export type SharedTaskStatus = 'pending' | 'in_progress' | 'completed' | 'failed';

export interface SharedTask {
  id: number;
  title: string;
  description?: string;
  status: SharedTaskStatus;
  assignee?: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  result?: string;
}

export interface CreateSharedTaskInput {
  title: string;
  description?: string;
  assignee?: string;
  createdBy: string;
}

export interface UpdateSharedTaskInput {
  status?: SharedTaskStatus;
  assignee?: string;
  result?: string;
}

export interface SharedTaskListFilter {
  status?: SharedTaskStatus;
  assignee?: string;
}

function normalizeTasks(raw: string): SharedTask[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];

    return parsed
      .filter((item): item is SharedTask => {
        if (!item || typeof item !== 'object') return false;
        const candidate = item as Partial<SharedTask>;
        return typeof candidate.id === 'number'
          && typeof candidate.title === 'string'
          && typeof candidate.status === 'string'
          && typeof candidate.createdBy === 'string'
          && typeof candidate.createdAt === 'string'
          && typeof candidate.updatedAt === 'string';
      })
      .map((task) => ({ ...task }));
  } catch {
    return [];
  }
}

export function getTasksFilePath(teamDir: string): string {
  return path.join(teamDir, 'tasks', 'tasks.json');
}

export function ensureTasksFile(teamDir: string): string {
  const tasksPath = getTasksFilePath(teamDir);
  fs.mkdirSync(path.dirname(tasksPath), { recursive: true });
  if (!fs.existsSync(tasksPath)) {
    fs.writeFileSync(tasksPath, '[]', 'utf8');
  }
  return tasksPath;
}

export function listSharedTasks(teamDir: string, filter?: SharedTaskListFilter): SharedTask[] {
  const tasksPath = ensureTasksFile(teamDir);
  const tasks = normalizeTasks(fs.readFileSync(tasksPath, 'utf8'));

  return tasks.filter((task) => {
    if (filter?.status && task.status !== filter.status) return false;
    if (filter?.assignee && task.assignee !== filter.assignee) return false;
    return true;
  });
}

export async function createSharedTask(
  teamDir: string,
  input: CreateSharedTaskInput,
): Promise<SharedTask> {
  const tasksPath = ensureTasksFile(teamDir);

  return await withLockedFile(tasksPath, async () => {
    const existing = listSharedTasks(teamDir);
    const nextId = existing.reduce((maxId, task) => Math.max(maxId, task.id), 0) + 1;
    const now = new Date().toISOString();

    const task: SharedTask = {
      id: nextId,
      title: input.title,
      description: input.description,
      status: 'pending',
      assignee: input.assignee,
      createdBy: input.createdBy,
      createdAt: now,
      updatedAt: now,
    };

    existing.push(task);
    fs.writeFileSync(tasksPath, JSON.stringify(existing, null, 2), 'utf8');
    return task;
  });
}

export async function updateSharedTask(
  teamDir: string,
  taskId: number,
  updates: UpdateSharedTaskInput,
): Promise<SharedTask> {
  const tasksPath = ensureTasksFile(teamDir);

  return await withLockedFile(tasksPath, async () => {
    const tasks = listSharedTasks(teamDir);
    const index = tasks.findIndex((task) => task.id === taskId);
    if (index === -1) {
      throw new Error(`Task ${taskId} not found.`);
    }

    const updated: SharedTask = {
      ...tasks[index],
      ...updates,
      updatedAt: new Date().toISOString(),
    };

    tasks[index] = updated;
    fs.writeFileSync(tasksPath, JSON.stringify(tasks, null, 2), 'utf8');
    return updated;
  });
}
