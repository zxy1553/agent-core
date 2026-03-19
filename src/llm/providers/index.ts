/**
 * Provider factory and registry.
 *
 * Manages provider registration and instantiation.
 * New providers can be registered at runtime via registerProvider().
 */

import type { LLMProvider, LLMProviderConfig, ProviderFactory } from '../types';
import { TIMIProvider } from './timi';
import { VenusProvider } from './venus';

// ---------------------------------------------------------------------------
// Built-in provider factories
// ---------------------------------------------------------------------------

const builtInProviders: Record<string, ProviderFactory> = {
  timi: (config: LLMProviderConfig) => new TIMIProvider(config),
  venus: (config: LLMProviderConfig) => new VenusProvider(config),
};

// ---------------------------------------------------------------------------
// Custom provider registry
// ---------------------------------------------------------------------------

const customProviders = new Map<string, ProviderFactory>();

/**
 * Register a custom provider factory.
 * Overrides built-in providers if the name collides.
 */
export function registerProvider(name: string, factory: ProviderFactory): void {
  customProviders.set(name, factory);
}

/**
 * Unregister a custom provider.
 */
export function unregisterProvider(name: string): void {
  customProviders.delete(name);
}

/**
 * Create a provider instance by name.
 *
 * Resolution order:
 * 1. Custom providers (registered via registerProvider)
 * 2. Built-in providers (timi, venus)
 *
 * @throws Error if the provider name is not found.
 */
export function createProvider(name: string, config: LLMProviderConfig): LLMProvider {
  const factory = customProviders.get(name) ?? builtInProviders[name];

  if (!factory) {
    const available = [
      ...Object.keys(builtInProviders),
      ...customProviders.keys(),
    ];
    throw new Error(
      `Unknown LLM provider "${name}". Available providers: ${available.join(', ')}`,
    );
  }

  return factory(config);
}

/**
 * List all available provider names.
 */
export function listProviders(): string[] {
  return [
    ...new Set([
      ...Object.keys(builtInProviders),
      ...customProviders.keys(),
    ]),
  ];
}

// Re-export concrete providers for direct use
export { TIMIProvider } from './timi';
export { VenusProvider } from './venus';
