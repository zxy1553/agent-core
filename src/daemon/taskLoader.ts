/**
 * Task Loader -- Feature 70 (Agent Daemon Phase 1)
 *
 * Loads scheduled tasks from config and markdown files.
 * Supports YAML frontmatter in .md files for task definitions.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import * as yaml from 'js-yaml';
import type { AgentCoreConfig } from '../config';
import type { ScheduledTask, TaskTrigger, PromptTemplateVars } from './types';

// ============================================================================
// Default values for optional task fields
// ============================================================================

const TASK_DEFAULTS = {
  enabled: true,
  timeoutMinutes: 30,
  maxConcurrent: 1,
  onFailure: 'log' as const,
  maxRetries: 0,
};

// ============================================================================
// Config-based loading
// ============================================================================

/**
 * Load tasks from the daemon section of AgentCoreConfig.
 * Applies defaults for optional fields.
 */
export function loadTasksFromConfig(config: AgentCoreConfig): ScheduledTask[] {
  const tasks = config.daemon?.tasks;
  if (!tasks || tasks.length === 0) {
    return [];
  }

  return tasks.map((t) => ({
    ...TASK_DEFAULTS,
    ...t,
  }));
}

// ============================================================================
// Markdown file loading
// ============================================================================

/** Regex to extract YAML frontmatter delimited by --- */
const FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/;

interface MarkdownFrontmatter {
  name?: string;
  description?: string;
  agent?: string;
  trigger?: unknown;
  cwd?: string;
  enabled?: boolean;
  timeoutMinutes?: number;
  maxConcurrent?: number;
  onFailure?: string;
  maxRetries?: number;
}

/**
 * Parse a task trigger from frontmatter data.
 * Returns null if the trigger is invalid.
 */
function parseTrigger(raw: unknown): TaskTrigger | null {
  if (raw == null || typeof raw !== 'object') {
    return null;
  }

  const obj = raw as Record<string, unknown>;

  if (obj.type === 'cron' && typeof obj.expression === 'string') {
    const trigger: TaskTrigger = { type: 'cron', expression: obj.expression };
    if (typeof obj.timezone === 'string') {
      trigger.timezone = obj.timezone;
    }
    return trigger;
  }

  if (obj.type === 'interval' && typeof obj.intervalMs === 'number') {
    if (obj.intervalMs < 10000) {
      return null;
    }
    return { type: 'interval', intervalMs: obj.intervalMs };
  }

  return null;
}

/**
 * Load a single scheduled task from markdown content with YAML frontmatter.
 *
 * The frontmatter must contain at minimum: name, trigger.
 * The markdown body after the frontmatter becomes the prompt.
 * If the file lacks valid frontmatter or required fields, returns null.
 */
export function loadTaskFromMarkdown(
  content: string,
  filename: string,
): ScheduledTask | null {
  const match = FRONTMATTER_RE.exec(content.trim());
  if (!match) {
    return null;
  }

  const [, yamlStr, body] = match;

  let frontmatter: MarkdownFrontmatter;
  try {
    const parsed = yaml.load(yamlStr);
    if (parsed == null || typeof parsed !== 'object') {
      return null;
    }
    frontmatter = parsed as MarkdownFrontmatter;
  } catch {
    return null;
  }

  // Name: from frontmatter or derived from filename
  const name = frontmatter.name ?? path.basename(filename, path.extname(filename));
  if (!name) {
    return null;
  }

  // Trigger is required
  const trigger = parseTrigger(frontmatter.trigger);
  if (!trigger) {
    return null;
  }

  // Prompt is the markdown body; must not be empty
  const prompt = body.trim();
  if (!prompt) {
    return null;
  }

  const task: ScheduledTask = {
    ...TASK_DEFAULTS,
    name,
    prompt,
    trigger,
  };

  if (frontmatter.description != null) task.description = frontmatter.description;
  if (frontmatter.agent != null) task.agent = frontmatter.agent;
  if (frontmatter.cwd != null) task.cwd = frontmatter.cwd;
  if (frontmatter.enabled != null) task.enabled = frontmatter.enabled;
  if (frontmatter.timeoutMinutes != null) task.timeoutMinutes = frontmatter.timeoutMinutes;
  if (frontmatter.maxConcurrent != null) task.maxConcurrent = frontmatter.maxConcurrent;
  if (frontmatter.onFailure === 'log' || frontmatter.onFailure === 'retry') {
    task.onFailure = frontmatter.onFailure;
  }
  if (frontmatter.maxRetries != null) task.maxRetries = frontmatter.maxRetries;

  return task;
}

/**
 * Load all .md task files from a directory.
 * Non-parseable files are silently skipped.
 */
export function loadTasksFromDirectory(dir: string): ScheduledTask[] {
  if (!fs.existsSync(dir)) {
    return [];
  }

  const entries = fs.readdirSync(dir);
  const tasks: ScheduledTask[] = [];

  for (const entry of entries) {
    if (!entry.endsWith('.md')) {
      continue;
    }

    const filePath = path.join(dir, entry);
    let stat: fs.Stats;
    try {
      stat = fs.statSync(filePath);
    } catch {
      continue;
    }

    if (!stat.isFile()) {
      continue;
    }

    let content: string;
    try {
      content = fs.readFileSync(filePath, 'utf-8');
    } catch {
      continue;
    }

    const task = loadTaskFromMarkdown(content, entry);
    if (task) {
      tasks.push(task);
    }
  }

  return tasks;
}

// ============================================================================
// Merged loading
// ============================================================================

/**
 * Load all tasks from both config and file system.
 * File-based tasks override config-based tasks with the same name.
 */
export function loadAllTasks(
  config: AgentCoreConfig,
  tasksDir?: string,
): ScheduledTask[] {
  const configTasks = loadTasksFromConfig(config);
  const fileTasks = tasksDir ? loadTasksFromDirectory(tasksDir) : [];

  // Build map: config tasks first, then file tasks override by name
  const taskMap = new Map<string, ScheduledTask>();

  for (const task of configTasks) {
    taskMap.set(task.name, task);
  }

  for (const task of fileTasks) {
    taskMap.set(task.name, task);
  }

  return Array.from(taskMap.values());
}

// ============================================================================
// Prompt template variable substitution
// ============================================================================

/**
 * Build prompt template variables from current environment.
 */
export function buildPromptVars(taskName: string, cwd?: string): PromptTemplateVars {
  const now = new Date();
  return {
    date: now.toISOString().slice(0, 10),
    time: now.toTimeString().slice(0, 8),
    datetime: now.toISOString(),
    cwd: cwd ?? process.cwd(),
    task_name: taskName,
  };
}

/**
 * Replace {variable} placeholders in a prompt string.
 * Known variables: date, time, datetime, cwd, task_name.
 * Unknown placeholders are left as-is.
 */
export function substitutePromptVars(
  prompt: string,
  vars: PromptTemplateVars,
): string {
  const varMap: Record<string, string> = {
    date: vars.date,
    time: vars.time,
    datetime: vars.datetime,
    cwd: vars.cwd,
    task_name: vars.task_name,
  };

  return prompt.replace(/\{(\w+)\}/g, (original, key: string) => {
    if (key in varMap) {
      return varMap[key];
    }
    return original;
  });
}
