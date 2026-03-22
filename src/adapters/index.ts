// Base adapter
export { AgentAdapter, BaseAdapter, AdapterOptions } from './base';
/** @deprecated Use CoreEvent from '../events' instead. */
export { AdapterEvent } from './base';

// CLI adapter
export { CLIAdapter, CLIAdapterOptions, createCLIAdapter } from './cli';

// HTTP adapter
export { HTTPAdapter, HTTPAdapterOptions, createHTTPAdapter } from './http';

// Manager
export { AdapterManager, createAdapterManager } from './manager';
