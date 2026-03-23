import { z } from 'zod';

/**
 * Telemetry configuration schema
 */
export const TelemetryConfigSchema = z.object({
  enabled: z.boolean().default(true),
  serviceName: z.string().default('agent-core'),
  otlpEndpoint: z.string().optional(),
  otlpProtocol: z.enum(['grpc', 'http']).default('http'),
  attributes: z.record(z.string(), z.string()).optional(),
  exportInterval: z.number().default(5000),
});

export type TelemetryConfig = z.infer<typeof TelemetryConfigSchema>;

/**
 * Session attributes for span creation
 */
export interface SessionAttributes {
  model: string;
  provider: string;
}
