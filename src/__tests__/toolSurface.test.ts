// src/__tests__/toolSurface.test.ts
import {
  type ToolSource,
  type ToolCapabilityClass,
  type ToolExposureLevel,
  type RuntimeToolDescriptor,
  type ToolSurface,
  type ToolExposurePolicy,
  type SurfaceTransition,
  type ToolSurfaceDiagnostics,
  DEFAULT_EXPOSURE_POLICY,
  createEmptyToolSurface,
} from '../toolSurface';

describe('toolSurface types', () => {
  test('DEFAULT_EXPOSURE_POLICY has expected defaults', () => {
    expect(DEFAULT_EXPOSURE_POLICY.maxTools).toBe(128);
    expect(DEFAULT_EXPOSURE_POLICY.tokenBudget).toBe(50000);
    expect(DEFAULT_EXPOSURE_POLICY.alwaysExposeCategories).toEqual(['FILE_CORE']);
    expect(DEFAULT_EXPOSURE_POLICY.enableSelection).toBe(false);
    expect(DEFAULT_EXPOSURE_POLICY.enableCompression).toBe(false);
    expect(DEFAULT_EXPOSURE_POLICY.enableMetaTool).toBe(true);
    expect(DEFAULT_EXPOSURE_POLICY.maxMcpTools).toBe(50);
    expect(DEFAULT_EXPOSURE_POLICY.maxPluginTools).toBe(30);
  });

  test('createEmptyToolSurface returns clean state', () => {
    const surface = createEmptyToolSurface();
    expect(surface.available).toEqual([]);
    expect(surface.exposed).toEqual([]);
    expect(surface.hidden).toEqual([]);
    expect(surface.deferred).toEqual([]);
    expect(surface.excluded).toEqual([]);
    expect(surface.tokenUsed).toBe(0);
    expect(surface.compressionApplied).toBe(false);
    expect(surface.selectionApplied).toBe(false);
    expect(surface.maxToolsLimit).toBe(128);
  });
});
